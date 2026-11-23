import type { SessionId } from './ids.ts';
import type { ToolDefinition } from './tool.ts';

/** Contract versions this kernel accepts, newest first. */
export const SUBAGENT_CONTRACTS = ['subagent@1'] as const;

/** How deep subagents may nest: a top-level session is depth 0. A kernel constant, not a setting. */
export const MAX_SUBAGENT_DEPTH = 3;

export interface SubagentSpec {
  /** The child's first input. */
  task: string;
  /**
   * Short name shown to the user next to the subagent's activity and
   * approval requests, and used to address it later. Lowercase letters,
   * digits and dashes; defaults to `agent-<n>`. Unique among open siblings.
   */
  name?: string;
  /** Tools the child may use; must be a subset of the parent's. Omitted: the parent's tools. */
  tools?: string[];
  /** The parent's directory or a directory inside it. Omitted: the parent's directory. */
  cwd?: string;
}

/**
 * A subagent run as a child session with its own log, history and turns.
 * It stays open after answering until its parent closes it, so the parent
 * can send it more work.
 */
export interface ChildSession {
  readonly sessionId: SessionId;
  readonly name: string;
  /** Answer to the task it was spawned with; rejects if that turn did not complete. */
  result(): Promise<string>;
  /** Sends the next task and resolves with its answer. Rejects while a task is still running. */
  send(task: string): Promise<string>;
  /** Interrupts any running task, closes the child and every subagent it opened. */
  close(reason?: string): Promise<void>;
}

export interface ChildInfo {
  sessionId: SessionId;
  name: string;
  state: 'idle' | 'running';
}

/**
 * Given only to the `execute` of tools a subagent@1 plugin declares. It acts
 * on the children of the calling session only.
 */
export interface SpawnHandle {
  spawn(spec: SubagentSpec): Promise<ChildSession>;
  /** Open children of this session. */
  list(): ChildInfo[];
  /** An open child of this session by name or session id; throws when there is none. */
  get(nameOrId: string): ChildSession;
}

/** Declares the tools the model uses to delegate; the kernel registers them and hands them a SpawnHandle. */
export interface SubagentProvider {
  readonly contract: (typeof SUBAGENT_CONTRACTS)[number];
  tools(): ToolDefinition[];
}
