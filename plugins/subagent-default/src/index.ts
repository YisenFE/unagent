import { definePlugin, type SubagentProvider, type ToolDefinition, type ToolResult } from '@unagent/contracts';

const failed = (message: string): ToolResult => ({ status: 'error', code: 'failed', message });

/**
 * Delegates a task to a subagent: a child session with its own history that
 * may use the listed tools (a subset of this session's) and reports back one
 * answer. Not read-only, so approval treats it as high risk.
 */
export const agentTool: ToolDefinition = {
  name: 'agent',
  description:
    'Delegate a self-contained task to a subagent that works in its own session and returns its final answer. '
    + 'Give it everything it needs in `task`; it cannot see this conversation. Optionally limit its `tools`.',
  input: {
    type: 'object',
    properties: {
      task: { type: 'string', minLength: 1 },
      tools: { type: 'array', items: { type: 'string' } },
      cwd: { type: 'string' },
    },
    required: ['task'],
    additionalProperties: false,
  },
  annotations: {},
  async execute(input, ctx) {
    if (ctx.spawn === undefined) return failed('subagents are not available here');
    const { task, tools, cwd } = input as { task: string; tools?: string[]; cwd?: string };
    try {
      const child = await ctx.spawn.spawn({ task, ...(tools === undefined ? {} : { tools }), ...(cwd === undefined ? {} : { cwd }) });
      return { status: 'ok', output: await child.result() };
    } catch (error) {
      return failed(error instanceof Error ? error.message : String(error));
    }
  },
};

export const defaultSubagents: SubagentProvider = { contract: 'subagent@1', tools: () => [agentTool] };

export const subagentDefault = definePlugin<undefined>({
  name: 'subagent-default',
  provides: ['subagent'],
  resolveConfig: () => undefined,
  apply(ctx) {
    ctx.provide('subagent', defaultSubagents);
  },
});
