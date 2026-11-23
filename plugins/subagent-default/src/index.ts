import { definePlugin, type ExecContext, type SpawnHandle, type SubagentProvider, type ToolDefinition, type ToolResult } from '@unagent/contracts';

const failed = (message: string): ToolResult => ({ status: 'error', code: 'failed', message });
const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** Runs `body` with the SpawnHandle, turning thrown errors into tool errors the model can read. */
const withSpawn = async (ctx: ExecContext, body: (spawn: SpawnHandle) => Promise<ToolResult>): Promise<ToolResult> => {
  if (ctx.spawn === undefined) return failed('subagents are not available here');
  try {
    return await body(ctx.spawn);
  } catch (error) {
    return failed(errorText(error));
  }
};

const NAME = { type: 'string', pattern: '^[a-z][a-z0-9-]{0,31}$' } as const;

/**
 * Starts a subagent: a child session with its own history that may use the
 * listed tools (a subset of this session's) and answers its task. It stays
 * open afterwards, so more work can be sent with `agent_send`, until it is
 * closed with `agent_close`.
 */
export const agentTool: ToolDefinition = {
  name: 'agent',
  description:
    'Start a subagent on a self-contained task and wait for its answer. Give it everything it needs in `task`; it cannot see this conversation. '
    + 'Name it so the user can tell subagents apart; it stays open for `agent_send` until you close it with `agent_close`. Optionally limit its `tools`.',
  input: {
    type: 'object',
    properties: { task: { type: 'string', minLength: 1 }, name: NAME, tools: { type: 'array', items: { type: 'string' } }, cwd: { type: 'string' } },
    required: ['task'],
    additionalProperties: false,
  },
  annotations: {},
  execute: (input, ctx) =>
    withSpawn(ctx, async (spawn) => {
      const { task, name, tools, cwd } = input as { task: string; name?: string; tools?: string[]; cwd?: string };
      const child = await spawn.spawn({ task, ...(name === undefined ? {} : { name }), ...(tools === undefined ? {} : { tools }), ...(cwd === undefined ? {} : { cwd }) });
      return { status: 'ok', output: { subagent: child.name, answer: await child.result() } };
    }),
};

export const agentSendTool: ToolDefinition = {
  name: 'agent_send',
  description: 'Send the next task to an open subagent and wait for its answer. It remembers its earlier tasks.',
  input: { type: 'object', properties: { name: { type: 'string', minLength: 1 }, task: { type: 'string', minLength: 1 } }, required: ['name', 'task'], additionalProperties: false },
  annotations: {},
  execute: (input, ctx) =>
    withSpawn(ctx, async (spawn) => {
      const { name, task } = input as { name: string; task: string };
      const child = spawn.get(name);
      return { status: 'ok', output: { subagent: child.name, answer: await child.send(task) } };
    }),
};

export const agentCloseTool: ToolDefinition = {
  name: 'agent_close',
  description: 'Close an open subagent once its work is done, stopping any task it is still running and every subagent it opened.',
  input: { type: 'object', properties: { name: { type: 'string', minLength: 1 }, reason: { type: 'string' } }, required: ['name'], additionalProperties: false },
  // Closing only ends work the model itself started; it changes nothing outside the session.
  annotations: { readOnly: true },
  execute: (input, ctx) =>
    withSpawn(ctx, async (spawn) => {
      const { name, reason } = input as { name: string; reason?: string };
      const child = spawn.get(name);
      await child.close(reason ?? 'closed by its parent');
      return { status: 'ok', output: `closed subagent ${child.name}` };
    }),
};

export const agentListTool: ToolDefinition = {
  name: 'agent_list',
  description: 'List the subagents this session has open and whether each is working.',
  input: { type: 'object', additionalProperties: false },
  annotations: { readOnly: true },
  execute: (_input, ctx) => withSpawn(ctx, async (spawn) => ({ status: 'ok', output: spawn.list().map(({ name, state }) => ({ name, state })) })),
};

export const SUBAGENT_TOOLS: readonly ToolDefinition[] = [agentTool, agentSendTool, agentCloseTool, agentListTool];

export const defaultSubagents: SubagentProvider = { contract: 'subagent@1', tools: () => [...SUBAGENT_TOOLS] };

export const subagentDefault = definePlugin<undefined>({
  name: 'subagent-default',
  provides: ['subagent'],
  resolveConfig: () => undefined,
  apply(ctx) {
    ctx.provide('subagent', defaultSubagents);
  },
});
