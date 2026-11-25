import type { JsonSchema, JsonValue } from './ids.ts';
import type { TurnHandle } from './loop.ts';
import type { ToolResult, TurnOutcome } from './messages.ts';
import type { StoredPluginKind } from './plugin-store.ts';

export const PLUGIN_RUNNER_CONTRACTS = ['plugin-runner@1'] as const;

/** A tool a running model-written plugin declared. */
export interface RunnerToolSpec {
  name: string;
  description: string;
  input: JsonSchema;
  readOnly: boolean;
}

/**
 * A model-written plugin running outside the daemon process. Its tools get
 * only their input (no files, shell or network); a loop reaches the session
 * only through the TurnHandle it is given, over the process boundary.
 */
export interface RunningPlugin {
  readonly tools: readonly RunnerToolSpec[];
  callTool(name: string, input: JsonValue, signal: AbortSignal): Promise<ToolResult>;
  runTurn(turn: TurnHandle): Promise<TurnOutcome>;
  /** Stops the process; later calls fail. */
  close(): Promise<void>;
}

/**
 * Runs one orchestration script: `export default async ({ call, signal }) => result`.
 * `call(name, args)` reaches the daemon only through `onCall`, which the kernel
 * answers by running that tool through the pipeline.
 */
export interface ScriptRun {
  source: string;
  label: string;
  onCall(name: string, args: JsonValue): Promise<ToolResult>;
  signal: AbortSignal;
}

/** The script's JSON return value, or why it failed. */
export type ScriptOutcome = { status: 'ok'; value: JsonValue } | { status: 'error'; message: string };

/** Starts model-written plugins in an isolated process. */
export interface PluginRunner {
  readonly contract: (typeof PLUGIN_RUNNER_CONTRACTS)[number];
  /** Throws when the source does not load or does not match `kind`. */
  start(source: string, kind: StoredPluginKind, label: string): Promise<RunningPlugin>;
  /** Runs a script to completion in its own sandboxed process; optional, so older runners still load. */
  runScript?(run: ScriptRun): Promise<ScriptOutcome>;
}
