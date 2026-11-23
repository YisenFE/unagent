import { HarnessError, SESSION_FORMAT_VERSION, WORKSPACE_CONTRACTS, type CallId, type SessionId } from '@unagent/contracts';
import { requireContract } from '../host/contracts.ts';
import { checkLoggedPluginEvents, runPluginRecovery } from '../host/plugin-events.ts';
import type { PluginEventRegistry } from '../host/profile-check.ts';
import type { Scope } from '../host/scope.ts';
import { newSessionId } from '../ids.ts';
import { EventLog } from '../log/event-log.ts';
import { upgradeLog } from '../log/format.ts';
import { recoverLog, type RecoveryResult } from './recovery.ts';
import { Session, type SessionConfig } from './session.ts';
import { filteredToolRegistry } from '../tools/registry.ts';
import { SubagentTree, type ChildPlan } from './subagents.ts';

export interface CreateSessionOptions {
  cwd: string;
  profile?: string;
}

/** Child-session facts from session/created; absent for top-level sessions. */
interface Lineage {
  parent?: { sessionId: SessionId; callId: CallId };
  name?: string;
  depth: number;
  tools?: string[];
}

export class SessionManager {
  private readonly profile: Scope;
  private readonly config: SessionConfig;
  private readonly now: () => number;
  private readonly events: PluginEventRegistry;
  private readonly subagentTools: ReadonlySet<string>;
  /** Open subagents of live sessions. */
  readonly tree: SubagentTree;
  protected readonly live = new Map<SessionId, Session>();

  constructor(profile: Scope, config: SessionConfig, events: PluginEventRegistry, subagentTools: ReadonlySet<string>, now: () => number = Date.now) {
    this.profile = profile;
    this.config = config;
    this.events = events;
    this.subagentTools = subagentTools;
    this.now = now;
    this.tree = new SubagentTree({ openChild: (parent, callId, plan) => this.openChild(parent, callId, plan) });
  }

  async create(options: CreateSessionOptions): Promise<Session> {
    return this.open(options.cwd, options.profile ?? 'default', { depth: 0 });
  }

  /** Creates and starts a child session for a subagent call. See docs/plugin-architecture.md, "subagent@1". */
  private async openChild(parent: Session, callId: CallId, plan: ChildPlan): Promise<Session> {
    const child = await this.open(plan.cwd, 'subagent', { parent: { sessionId: parent.id, callId }, name: plan.name, depth: plan.depth, tools: plan.tools });
    await child.inheritApprovalPolicy(parent.approvalPolicy());
    return child;
  }

  private async open(cwd: string, profile: string, lineage: Lineage): Promise<Session> {
    const id = newSessionId();
    const store = this.profile.get('store');
    const handle = await store.create({ formatVersion: SESSION_FORMAT_VERSION, sessionId: id, createdAt: this.now() });
    const log = new EventLog(id, handle, [], this.now);
    const session = await this.start(id, log, cwd, lineage);
    await log.append({
      type: 'session/created', profile, cwd,
      ...(lineage.parent === undefined ? {} : { parent: lineage.parent, name: lineage.name, depth: lineage.depth, tools: lineage.tools }),
    });
    if (lineage.parent !== undefined && lineage.name !== undefined) {
      this.tree.register(session, { sessionId: id, name: lineage.name, depth: lineage.depth, parentId: lineage.parent.sessionId });
    }
    return session;
  }

  get(id: SessionId): Session | undefined {
    const session = this.live.get(id);
    return session?.state === 'closed' ? undefined : session;
  }

  require(id: SessionId): Session {
    const session = this.get(id);
    if (session === undefined) throw new HarnessError('session_not_found', `session ${id} is not loaded`);
    return session;
  }

  /**
   * Loads a session from the store and closes anything a crash left open
   * (see docs/architecture.md, "Recovery"). A session already loaded in this
   * process is returned as is.
   */
  async resume(id: SessionId): Promise<{ session: Session; recovery: RecoveryResult | null }> {
    const loaded = this.get(id);
    if (loaded !== undefined) return { session: loaded, recovery: null };
    const handle = await this.profile.get('store').open(id);
    const stored = upgradeLog(await handle.load());
    const created = stored.events.find((event) => event.type === 'session/created');
    if (created?.type !== 'session/created') throw new HarnessError('log_corrupt', `session ${id} has no session/created event`);
    checkLoggedPluginEvents(id, stored.events, this.events);
    const log = new EventLog(id, handle, stored.events, this.now);
    // A resumed subagent is not reattached to its parent: it runs as an ordinary session with its narrowed tools.
    const session = await this.start(id, log, created.cwd, {
      depth: created.depth ?? 0,
      ...(created.tools === undefined ? {} : { tools: created.tools }),
      ...(created.name === undefined ? {} : { name: created.name }),
    });
    const recovery = await recoverLog(log, stored.droppedBytes);
    await runPluginRecovery(log, session.scope, this.events, id);
    if (recovery.requeued.length > 0) session.enqueue(recovery.requeued);
    return { session, recovery };
  }

  counts(): { activeTurns: number; sessions: number } {
    const sessions = [...this.live.values()].filter((session) => session.state !== 'closed');
    return { activeTurns: sessions.filter((session) => session.state === 'running').length, sessions: sessions.length };
  }

  /** Closes a session and, first, every subagent below it. */
  async close(id: SessionId, by: string, reason: string): Promise<void> {
    await this.tree.close(id, by, reason);
    await this.live.get(id)?.close();
  }

  async closeAll(): Promise<void> {
    for (const session of this.live.values()) await this.tree.close(session.id, 'kernel', 'daemon stopped');
    await Promise.all([...this.live.values()].map((session) => session.close()));
    this.live.clear();
  }

  protected async start(id: SessionId, log: EventLog, cwd: string, lineage: Lineage): Promise<Session> {
    const scope = this.profile.fork(id);
    // A child sees only its allowed tools; the restricted registry shadows the shared one in its scope.
    if (lineage.tools !== undefined) scope.provide('tools', filteredToolRegistry(scope.get('tools'), lineage.tools));
    const provider = requireContract('workspace', scope.tryGet('workspace'), WORKSPACE_CONTRACTS, ['open'], 'add workspace-local to the profile');
    const workspace = await provider.open(cwd);
    // `spawn` runs only after construction, so the closure never sees an unassigned binding.
    const session: Session = new Session({
      id, scope, log, cwd: workspace.root, workspace, config: this.config, now: this.now,
      depth: lineage.depth, ...(lineage.tools === undefined ? {} : { tools: lineage.tools }),
      ...(lineage.name === undefined ? {} : { name: lineage.name }),
      subagentTools: this.subagentTools,
      spawnHandle: (callId, signal) => this.tree.handle(session, callId, signal),
    });
    this.live.set(id, session);
    if (lineage.parent === undefined) this.tree.register(session, null);
    return session;
  }
}
