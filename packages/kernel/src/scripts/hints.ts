import type { JsonValue, ToolResult } from '@unagent/contracts';
import { RUN_SCRIPT } from './tool.ts';

/**
 * Nudges toward run_script. They are part of the tool/result the kernel logs,
 * so a replay of the log gives the model exactly the same history.
 */

/** Appended to the result of the Nth direct read-only call of a turn (and every Nth after). */
export const scriptHint = (count: number): string =>
  `[note: ${count} direct tool calls in this turn so far. Before the next call, check whether the remaining steps can be combined into one run_script; `
  + `if they can, do the rest in one run_script and return only what you need; it keeps those results out of your context.]`;

/** Adds the hint to a result the model will read; a non-string output keeps its shape under `output`. */
export const withScriptHint = (result: ToolResult, count: number): ToolResult => {
  if (result.status !== 'ok') return { ...result, message: `${result.message}\n${scriptHint(count)}` };
  const output: JsonValue = typeof result.output === 'string' ? `${result.output}\n\n${scriptHint(count)}` : { output: result.output, note: scriptHint(count) };
  return { ...result, output };
};

/** Says how much a script kept out of the model's context. */
export const withScriptSavings = (result: ToolResult, calls: number): ToolResult => {
  if (result.status !== 'ok' || calls === 0) return result;
  return { status: 'ok', output: { result: result.output, note: `${calls} tool call${calls === 1 ? '' : 's'} ran inside this script; their results were not added to your context.` } };
};

/**
 * Counts a turn's direct read-only calls and says when the next result gets
 * the hint. Calls inside a script and run_script itself are not counted;
 * once the model has used a script in the turn, it is not reminded again.
 */
export class HintCounter {
  private readonly every: number;
  private count = 0;
  private usedScript = false;

  /** `every` 0 turns the hint off. */
  constructor(every: number) {
    this.every = every;
  }

  /** True when this call's result should carry the hint. */
  next(tool: string, readOnly: boolean): number | null {
    if (tool === RUN_SCRIPT) this.usedScript = true;
    if (this.every === 0 || this.usedScript || tool === RUN_SCRIPT || !readOnly) return null;
    this.count += 1;
    return this.count % this.every === 0 ? this.count : null;
  }
}
