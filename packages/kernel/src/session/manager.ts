import { HarnessError, SESSION_FORMAT_VERSION, WORKSPACE_CONTRACTS, type SessionId } from '@unagent/contracts';
import { requireContract } from '../host/contracts.ts';
import { checkLoggedPluginEvents, runPluginRecovery } from '../host/plugin-events.ts';
import type { PluginEventRegistry } from '../host/profile-check.ts';
import type { Scope } from '../host/scope.ts';
import { newSessionId } from '../ids.ts';
import { EventLog } from '../log/event-log.ts';
import { upgradeLog } from '../log/format.ts';
import { recoverLog, type RecoveryResult } from './recovery.ts';
import { Session, type SessionConfig } from './session.ts';

export interface CreateSessionOptions {
  cwd: string;
  profile?: string;
}

export class SessionManager {
  private readonly profile: Scope;
  private readonly config: SessionConfig;
  private readonly now: () => number;
  private readonly events: PluginEventRegistry;
  protected readonly live = new Map<SessionId, Session>();

  constructor(profile: Scope, config: SessionConfig, events: PluginEventRegistry, now: () => number = Date.now) {
    this.profile = profile;
    this.config = config;
    this.events = events;
    this.now = now;
  }

  async create(options: CreateSessionOptions): Promise<Session> {
    const id = newSessionId();
    const store = this.profile.get('store');
    const handle = await store.create({ formatVersion: SESSION_FORMAT_VERSION, sessionId: id, createdAt: this.now() });
    const log = new EventLog(id, handle, [], this.now);
    const session = await this.start(id, log, options.cwd);
    await log.append({ type: 'session/created', profile: options.profile ?? 'default', cwd: options.cwd });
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
    const session = await this.start(id, log, created.cwd);
    const recovery = await recoverLog(log, stored.droppedBytes);
    await runPluginRecovery(log, session.scope, this.events, id);
    if (recovery.requeued.length > 0) session.enqueue(recovery.requeued);
    return { session, recovery };
  }

  counts(): { activeTurns: number; sessions: number } {
    const sessions = [...this.live.values()].filter((session) => session.state !== 'closed');
    return { activeTurns: sessions.filter((session) => session.state === 'running').length, sessions: sessions.length };
  }

  async closeAll(): Promise<void> {
    await Promise.all([...this.live.values()].map((session) => session.close()));
    this.live.clear();
  }

  protected async start(id: SessionId, log: EventLog, cwd: string): Promise<Session> {
    const scope = this.profile.fork(id);
    const provider = requireContract('workspace', scope.tryGet('workspace'), WORKSPACE_CONTRACTS, ['open'], 'add workspace-local to the profile');
    const workspace = await provider.open(cwd);
    const session = new Session({ id, scope, log, cwd: workspace.root, workspace, config: this.config, now: this.now });
    this.live.set(id, session);
    return session;
  }
}
