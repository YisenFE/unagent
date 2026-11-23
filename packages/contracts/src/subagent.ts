import type { SessionId } from './ids.ts';
import type { ToolDefinition } from './tool.ts';

/** Contract versions this kernel accepts, newest first. */
export const SUBAGENT_CONTRACTS = ['subagent@1'] as const;

/** How deep subagents may nest: a top-level session is depth 0. A kernel constant, not a setting. */
export const MAX_SUBAGENT_DEPTH = 3;

export interface SubagentSpec {
  /** The child's first input. */
  task: string;
  /** Tools the child may use; must be a subset of the parent's. Omitted: the parent's tools. */
  tools?: string[];
  /** The parent's directory or a directory inside it. Omitted: the parent's directory. */
  cwd?: string;
}

/** A subagent run as a child session with its own log, history and turns. */
export interface ChildSession {
  readonly sessionId: SessionId;
  /** The child's final answer; rejects if its turn did not complete. Resolves at most once. */
  result(): Promise<string>;
}

/** Given only to the `execute` of tools a subagent@1 plugin declares. */
export interface SpawnHandle {
  spawn(spec: SubagentSpec): Promise<ChildSession>;
}

/** Declares the tools the model uses to delegate; the kernel registers them and hands them a SpawnHandle. */
export interface SubagentProvider {
  readonly contract: (typeof SUBAGENT_CONTRACTS)[number];
  tools(): ToolDefinition[];
}
