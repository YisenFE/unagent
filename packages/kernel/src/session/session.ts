import { HarnessError, type CallId, type InputId, type JsonValue, type InputSource, type SessionApprovalPolicy, type SpawnHandle, type SessionEvent, type SessionId, type SessionInfo, type TurnId, type Workspace } from '@unagent/contracts';
import { runEmit } from '../host/hooks.ts';
import type { Scope } from '../host/scope.ts';
import { newInputId } from '../ids.ts';
import type { EventLog } from '../log/event-log.ts';
import { EMPTY_MOUNTS, type MountRegistry } from '../mounts/registry.ts';
import { MountTable, type MountRef } from '../mounts/table.ts';
import { ToolPipeline, type ScriptHost } from '../tools/pipeline.ts';
import { createScriptHost } from '../scripts/host.ts';
import { latestPolicy, normalizePolicy } from '../tools/session-policy.ts';
import { latestWorkflowMode } from '../scripts/workflow.ts';
import { runTurn } from './turn.ts';

export interface SessionConfig {
  approvalTimeoutMs: number;
  spillChars: number;
  /** Requests estimated above this size fail the turn instead of being sent (no compaction before S6). */
  maxContextTokens: number;
  /** Calls one run_script may make; null means no limit. */
  maxScriptCalls: number | null;
  /** Direct read-only calls in a turn after which a result suggests run_script; 0 turns it off. */
  scriptHintEvery: number;
}

export const DEFAULT_SESSION_CONFIG: SessionConfig = {
  approvalTimeoutMs: 5 * 60_000,
  spillChars: 30_000,
  maxContextTokens: 200_000,
  maxScriptCalls: null,
  scriptHintEvery: 8,
};

export type SessionState = 'idle' | 'running' | 'closed';

/** Transport-level update: logged events plus unlogged streaming deltas. */
export type SessionUpdate =
  | { kind: 'event'; event: SessionEvent }
  | { kind: 'delta'; turnId: TurnId; text: string }
  | { kind: 'reasoning'; turnId: TurnId; text: string };

export interface SessionInit {
  id: SessionId;
  scope: Scope;
  log: EventLog;
  cwd: string;
  workspace: Workspace;
  config: SessionConfig;
  now?: () => number;
  /** 0 for a top-level session; a subagent's child is its parent's depth + 1. */
  depth?: number;
  /** Tools this session may use; undefined means every registered tool. */
  tools?: readonly string[];
  /** Set for subagent sessions: the name the parent gave it. */
  name?: string;
  teamTools?: ReadonlySet<string>;
  /** Risk of a delegation call from its input; see PipelineOptions.spawnRisk. */
  spawnRisk?: (args: JsonValue) => 'low' | 'high';
  /** The SpawnHandle for one call of a delegation tool. */
  spawnHandle?: (callId: CallId, signal: AbortSignal, args: JsonValue) => SpawnHandle;
  /** Plugins this agent may load at runtime, and the kernel tools that load them. */
  mountable?: MountRegistry;
  mountTools?: ReadonlySet<string>;
  /** `[agent] max_script_calls`; null or absent means no limit. */
  maxScriptCalls?: number | null;
}

const NO_SPAWN = (): SpawnHandle => {
  throw new HarnessError('contract_violation', 'subagents are not available in this session');
};

/**
 * Session actor. Inputs queue in the inbox; while idle the next turn takes all
 * queued inputs. Interrupt is cooperative through one AbortController per turn.
 */
export class Session {
  readonly id: SessionId;
  readonly cwd: string;
  readonly log: EventLog;
  readonly depth: number;
  /** Tools this session may use, or null for every registered tool. */
  readonly allowedTools: readonly string[] | null;
  private readonly init: SessionInit;
  private readonly pipeline: ToolPipeline;
  private readonly mounts: MountTable;
  private readonly inbox: InputId[] = [];
  private readonly listeners = new Set<(update: SessionUpdate) => void>();
  private stateValue: SessionState = 'idle';
  private turnAbort: AbortController | undefined;
  private loop: Promise<void> = Promise.resolve();
  private failure: unknown = undefined;
  private approvalPolicyValue: SessionApprovalPolicy | null;
  private workflowValue: boolean;

  constructor(init: SessionInit) {
    this.init = init;
    this.id = init.id;
    this.cwd = init.cwd;
    this.log = init.log;
    this.depth = init.depth ?? 0;
    this.allowedTools = init.tools ?? null;
    this.approvalPolicyValue = latestPolicy(init.log.events);
    this.workflowValue = latestWorkflowMode(init.log.events);
    const store = init.scope.tryGet('pluginStore');
    this.mounts = new MountTable(init.scope, init.mountable ?? EMPTY_MOUNTS, init.log,
      store === undefined ? undefined : { store, createdBy: { sessionId: init.id, agent: init.name ?? 'main' } });
    this.pipeline = new ToolPipeline({
      scope: init.scope, log: init.log, sessionId: init.id, cwd: init.cwd, workspace: init.workspace,
      approvalTimeoutMs: init.config.approvalTimeoutMs, spillChars: init.config.spillChars, now: init.now ?? Date.now,
      sessionPolicy: () => this.approvalPolicyValue,
      teamTools: init.teamTools ?? new Set(),
      spawnHandle: init.spawnHandle ?? NO_SPAWN,
      spawnRisk: init.spawnRisk ?? (() => 'low'),
      mounts: this.mounts,
      mountTools: init.mountTools ?? new Set(),
      ...this.scriptHost(init),
    });
    init.log.subscribe((event) => {
      runEmit(init.scope, 'session/event', event, () => undefined);
      this.publish({ kind: 'event', event });
    });
  }

  /** run_script support when the profile has a runner that can run scripts. */
  private scriptHost(init: SessionInit): { scripts?: ScriptHost } {
    const runner = init.scope.tryGet('pluginRunner');
    if (runner?.runScript === undefined) return {};
    return { scripts: createScriptHost({ runner, log: init.log, pipeline: () => this.pipeline, maxCalls: init.maxScriptCalls ?? null }) };
  }

  get state(): SessionState {
    return this.stateValue;
  }

  get scope(): Scope {
    return this.init.scope;
  }

  /** Model, approval policy and context limit this session runs with. */
  info(): SessionInfo {
    const model = this.init.scope.tryGet('model');
    const approver = this.init.scope.tryGet('approver');
    const policy = approver === undefined ? null : (approver.describe?.() ?? { mode: 'custom', allowTools: [], denyTools: [] });
    return {
      model: model?.displayName ?? model?.id ?? 'none',
      reasoning: model?.reasoning ?? null,
      approval: policy,
      sessionApproval: this.approvalPolicyValue,
      workflow: this.workflowValue,
      contextLimit: this.init.config.maxContextTokens,
    };
  }

  /** The name its parent gave this subagent session; null for a top-level session. */
  subagentName(): string | null {
    return this.init.name ?? null;
  }

  /** Logs session/closed and closes the session; used when a parent closes its subagent. */
  async closeAsSubagent(by: string, reason: string): Promise<void> {
    if (this.stateValue === 'closed') return;
    this.interrupt();
    await this.loop;
    await this.log.append({ type: 'session/closed', by, reason });
    await this.close();
  }

  /** Names of the tools this session may use. */
  toolNames(): string[] {
    return this.init.scope.get('tools').list().map((tool) => tool.name);
  }

  /** Plugins this agent loaded at runtime, in load order; an agent it starts gets the same. */
  mountedPlugins(): string[] {
    return this.mounts.names();
  }

  /** What this agent loaded, with the approved version of saved plugins. */
  mountRefs(): MountRef[] {
    return this.mounts.refs();
  }

  /** Loads plugins into a new child agent before its first turn; logged as done by the kernel. */
  async inheritMounts(refs: readonly MountRef[]): Promise<void> {
    for (const ref of refs) await this.mounts.load(ref.name, 'kernel:launcher', ref.stored);
  }

  /** The table the kernel's plugin_* tools act on. */
  get mountTable(): MountTable {
    return this.mounts;
  }

  /** Reloads what the log leaves loaded; used on resume, before any turn runs. */
  restoreMounts(): Promise<void> {
    return this.mounts.restore(this.log.events);
  }

  /** Resolves a path inside this session's workspace; rejects paths outside it. */
  resolvePath(path: string): Promise<string> {
    return this.init.workspace.fs.resolve(path);
  }

  /** Starts a child session with the parent's approval override; used by the kernel when a subagent is spawned. */
  async inheritApprovalPolicy(policy: SessionApprovalPolicy | null): Promise<void> {
    if (policy === null) return;
    await this.log.append({ type: 'approval/policy-changed', policy, by: 'kernel:parent' });
    this.approvalPolicyValue = policy;
  }

  /** Whether workflow mode is on; it shapes what the model is told about run_script from the next model request. */
  workflowMode(): boolean {
    return this.workflowValue;
  }

  /** Logs and applies workflow mode; it survives resume. */
  async setWorkflowMode(on: boolean, by: string): Promise<void> {
    this.assertOpen();
    if (on === this.workflowValue) return;
    await this.log.append({ type: 'session/workflow-mode', on, by });
    this.workflowValue = on;
  }

  /** The user's approval override for this session, or null when the profile policy applies unchanged. */
  approvalPolicy(): SessionApprovalPolicy | null {
    return this.approvalPolicyValue;
  }

  /**
   * Logs and applies an approval override; it takes effect for the next tool
   * call and survives resume. `null` resets it and forgets session-wide allows.
   */
  async setApprovalPolicy(policy: SessionApprovalPolicy | null, by: string): Promise<void> {
    this.assertOpen();
    // A child may never be looser than its parent, so its approval is fixed at spawn.
    if (this.depth > 0) throw new HarnessError('contract_violation', 'approval of a subagent session follows its parent and cannot be changed');
    const next = policy === null ? null : normalizePolicy(policy);
    await this.log.append({ type: 'approval/policy-changed', policy: next, by });
    this.approvalPolicyValue = next;
    if (next === null) this.pipeline.resetSessionAllows();
  }

  subscribe(listener: (update: SessionUpdate) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async submit(text: string, source: InputSource): Promise<InputId> {
    this.assertOpen();
    const inputId = newInputId();
    await this.log.append({ type: 'input/accepted', inputId, text, source });
    this.enqueue([inputId]);
    return inputId;
  }

  /** Re-queues inputs recovered from the log (accepted but never consumed). */
  enqueue(inputIds: InputId[]): void {
    this.assertOpen();
    this.inbox.push(...inputIds);
    if (this.stateValue === 'idle' && this.inbox.length > 0) this.startLoop();
  }

  /** Returns false when there is no running turn. */
  interrupt(): boolean {
    if (this.turnAbort === undefined || this.turnAbort.signal.aborted) return false;
    this.turnAbort.abort();
    return true;
  }

  /** Resolves when the inbox is drained and no turn is running. */
  whenIdle(): Promise<void> {
    return this.loop;
  }

  async close(): Promise<void> {
    if (this.stateValue === 'closed') return;
    this.interrupt();
    await this.loop;
    this.stateValue = 'closed';
    // Background commands belong to the session; none outlive it.
    this.init.workspace.shell.killAll?.();
    await this.log.close();
    await this.init.scope.dispose();
  }

  private startLoop(): void {
    this.stateValue = 'running';
    this.loop = this.drain().catch((error: unknown) => {
      // The log is no longer trustworthy; stop accepting work and surface it.
      this.failure = error;
      this.stateValue = 'closed';
    });
  }

  private async drain(): Promise<void> {
    while (this.inbox.length > 0) {
      const inputIds = this.inbox.splice(0);
      // A loop or context loaded during the previous turn takes over now, never mid-turn.
      await this.mounts.applyPending();
      this.turnAbort = new AbortController();
      await runTurn({
        scope: this.init.scope, log: this.log, pipeline: this.pipeline, cwd: this.cwd,
        maxContextTokens: this.init.config.maxContextTokens,
        signal: this.turnAbort.signal, onDelta: (turnId, text) => this.publish({ kind: 'delta', turnId, text }),
        onReasoning: (turnId, text) => this.publish({ kind: 'reasoning', turnId, text }),
        sessionPolicy: () => this.approvalPolicyValue,
        workflowMode: () => this.workflowValue,
        scriptHintEvery: this.init.config.scriptHintEvery,
      }, inputIds);
      this.turnAbort = undefined;
    }
    this.stateValue = 'idle';
  }

  private publish(update: SessionUpdate): void {
    for (const listener of this.listeners) {
      try {
        listener(update);
      } catch {
        // A broken subscriber must not stop the session; transports handle their own errors.
      }
    }
  }

  private assertOpen(): void {
    if (this.stateValue === 'closed') {
      throw new HarnessError('session_closed', `session ${this.id} is closed`, { cause: this.failure });
    }
  }
}
