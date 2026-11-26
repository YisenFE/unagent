import { createHash } from 'node:crypto';
import type { JsonValue, ToolDefinition } from '@unagent/contracts';

export const RUN_SCRIPT = 'run_script';
export const MAX_SCRIPT_SOURCE = 100_000;

export interface ScriptInput {
  purpose: string;
  tools: string[];
  source: string;
}

const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

/**
 * The model-facing run_script tool. The kernel runs it (ScriptHost); its own
 * `execute` is never reached. "Allow for this session" remembers the hash of
 * the source, so a different script asks again.
 */
export const runScriptTool: ToolDefinition = {
  name: RUN_SCRIPT,
  description: [
    'Run a short JavaScript program that makes several tool calls as one step. Prefer it whenever the steps you are about to take can be combined:',
    'chained steps (find, read, extract), branches on results, independent calls in parallel, agents. Only the value it returns comes back to you; the calls it makes are not added to your context.',
    '`source` is one ES module: export default async ({ call, signal }) => { ... return result; }.',
    'call(name, args) runs a tool from `tools` and resolves with its result ({ status: "ok", output } or { status: "error", code, message }); it does not throw.',
    'Calls run in parallel with Promise.all. Agents are tools too (subagent, agent_send). A script cannot call the model of this turn; start a subagent for a model answer.',
    'The script runs sandboxed: no files, network or processes except through call. The return value must be JSON.',
    'The user approves the script with its source; declared read-only tools then run without asking, tools that change things still ask per call.',
    'Loading a loop or context from a script takes effect when this turn ends; the script and the rest of this turn run under the current loop.',
  ].join(' '),
  input: {
    type: 'object',
    properties: {
      purpose: { type: 'string', minLength: 1, maxLength: 300, description: 'One line shown to the user in the approval request.' },
      tools: { type: 'array', items: { type: 'string' }, minItems: 1, description: 'Every tool the script may call.' },
      source: { type: 'string', minLength: 1, maxLength: MAX_SCRIPT_SOURCE },
    },
    required: ['purpose', 'tools', 'source'],
    additionalProperties: false,
  },
  annotations: {},
  sessionAllowKey: (input: JsonValue) => sha256((input as unknown as ScriptInput).source),
  execute: async () => ({ status: 'error', code: 'unknown_tool', message: 'run_script needs a plugin runner in the profile' }),
};
