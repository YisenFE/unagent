import type { CallId, JsonValue, PluginRunner, ToolCall, ToolResult } from '@unagent/contracts';
import type { EventLog } from '../log/event-log.ts';
import { newCallId } from '../ids.ts';
import type { ScriptGrant, ScriptHost, ToolPipeline } from '../tools/pipeline.ts';
import { withScriptSavings } from './hints.ts';
import type { ScriptInput } from './tool.ts';

export interface ScriptHostOptions {
  runner: PluginRunner;
  log: EventLog;
  pipeline: () => ToolPipeline;
  /** `[agent] max_script_calls`; null means no limit. */
  maxCalls: number | null;
}

const failed = (message: string): ToolResult => ({ status: 'error', code: 'failed', message });

/**
 * Runs one script per run_script call. Each `call` becomes a child call with
 * `parent` set: requested, then the pipeline's stages, then a tool/result
 * written in the order the script issued its calls (like a model's parallel
 * calls). The script's own result waits until every child has its result.
 */
export const createScriptHost = (options: ScriptHostOptions): ScriptHost => ({
  async run(call, turnId, signal) {
    const input = call.args as unknown as ScriptInput;
    const grant: ScriptGrant = { parent: call.id, tools: new Set(input.tools) };
    const ledger = new ChildLedger(options.log);
    let issued = 0;
    const onCall = async (name: string, args: JsonValue): Promise<ToolResult> => {
      if (signal.aborted) return { status: 'error', code: 'interrupted', message: 'the turn was interrupted' };
      if (options.maxCalls !== null && issued >= options.maxCalls) return failed(`this script reached the limit of ${options.maxCalls} calls ([agent] max_script_calls)`);
      issued += 1;
      const child: ToolCall = { id: newCallId(), name, args };
      const slot = ledger.reserve(child.id);
      await options.pipeline().request(child, turnId, call.id);
      const result = await options.pipeline().decideForScript(child, turnId, signal, grant).catch((error: unknown) => failed(error instanceof Error ? error.message : String(error)));
      return slot.settle(result);
    };
    const runScript = options.runner.runScript?.bind(options.runner);
    if (runScript === undefined) return failed('this plugin runner cannot run scripts');
    const outcome = await runScript({ source: input.source, label: `run_script ${call.id}`, onCall, signal });
    await ledger.closeOpen(signal.aborted ? 'the turn was interrupted' : 'the script ended before this call finished');
    if (outcome.status === 'ok') return withScriptSavings({ status: 'ok', output: outcome.value }, issued);
    return signal.aborted
      ? { status: 'error', code: 'interrupted', message: `the script was interrupted and may have partially run (${issued} calls made)` }
      : failed(`the script failed after ${issued} calls: ${outcome.message}`);
  },
});

interface Slot {
  callId: CallId;
  result: ToolResult | undefined;
  written: boolean;
  resolve: (result: ToolResult) => void;
  done: Promise<ToolResult>;
}

/** Child results in issue order: a call that finishes early waits until every earlier child is written. */
class ChildLedger {
  private readonly log: EventLog;
  private readonly slots: Slot[] = [];
  private writing: Promise<void> = Promise.resolve();

  constructor(log: EventLog) {
    this.log = log;
  }

  reserve(callId: CallId): { settle: (result: ToolResult) => Promise<ToolResult> } {
    let resolve: (result: ToolResult) => void = () => undefined;
    const done = new Promise<ToolResult>((r) => (resolve = r));
    const slot: Slot = { callId, result: undefined, written: false, resolve, done };
    this.slots.push(slot);
    return {
      settle: (result) => {
        slot.result = result;
        this.writing = this.writing.then(() => this.writeReady());
        return slot.done;
      },
    };
  }

  /** Children still without a result when the script ends are closed, so every requested call has exactly one result. */
  async closeOpen(reason: string): Promise<void> {
    for (const slot of this.slots) slot.result ??= { status: 'error', code: 'interrupted', message: `${reason}; it may have partially run` };
    this.writing = this.writing.then(() => this.writeReady());
    await this.writing;
  }

  private async writeReady(): Promise<void> {
    for (const slot of this.slots) {
      if (slot.written) continue;
      if (slot.result === undefined) return;
      slot.written = true;
      await this.log.append({ type: 'tool/result', callId: slot.callId, result: slot.result });
      slot.resolve(slot.result);
    }
  }
}
