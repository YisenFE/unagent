import { MESSAGE_KINDS, TASK_STATUSES, type MessageKind, type TaskPatch, type TaskStatus, type ToolDefinition } from '@unagent/contracts';
import { NAME, TEXT, object, ok, withSpawn } from './shared.ts';

const STATUS = { type: 'string', enum: [...TASK_STATUSES] };
const KIND = { type: 'string', enum: [...MESSAGE_KINDS] };
// Board and channel state live in the team's log and change nothing outside the session.
const INTERNAL = { readOnly: true };

export const teamTool: ToolDefinition = {
  name: 'team',
  description: 'Show who is on your team (agents, who started each, what they run on, whether they are working) and the open task board.',
  input: object({}),
  annotations: INTERNAL,
  execute: (_input, ctx) =>
    withSpawn(ctx, async (spawn) => ok({ you: spawn.team.self, members: spawn.team.members(), tasks: spawn.team.tasks().filter((task) => task.status !== 'done') })),
};

export const taskListTool: ToolDefinition = {
  name: 'task_list',
  description: 'List tasks on the team board, optionally by status or owner. Results, files and decisions are recorded there instead of in long messages.',
  input: object({ status: STATUS, owner: { type: 'string' } }),
  annotations: INTERNAL,
  execute: (input, ctx) => withSpawn(ctx, async (spawn) => ok(spawn.team.tasks(input as { status?: TaskStatus; owner?: string }))),
};

export const taskAddTool: ToolDefinition = {
  name: 'task_add',
  description: 'Add a task to the team board, optionally owned by an agent.',
  input: object({ title: TEXT, owner: { type: 'string' }, note: { type: 'string' } }, ['title']),
  annotations: INTERNAL,
  execute: (input, ctx) => withSpawn(ctx, async (spawn) => ok(await spawn.team.addTask(input as { title: string; owner?: string; note?: string }))),
};

export const taskUpdateTool: ToolDefinition = {
  name: 'task_update',
  description: 'Update a task: status, owner, a short note, and the paths of files that hold its results.',
  input: object({ id: TEXT, title: { type: 'string' }, status: STATUS, owner: { type: ['string', 'null'] }, note: { type: 'string' }, artifacts: { type: 'array', items: { type: 'string' } } }, ['id']),
  annotations: INTERNAL,
  execute: (input, ctx) =>
    withSpawn(ctx, async (spawn) => {
      const { id, ...patch } = input as unknown as { id: string } & TaskPatch;
      return ok(await spawn.team.updateTask(id, patch));
    }),
};

export const channelOpenTool: ToolDefinition = {
  name: 'channel_open',
  description:
    'Open a channel where agents you started (and you) talk directly, for work that needs back-and-forth such as an implementer and a reviewer settling a design. '
    + 'You do not see the conversation: members mark conclusions as decisions, anything only you can decide reaches you as an escalation, and you read it with channel_read when you need detail.',
  input: object({ name: NAME, topic: TEXT, goal: TEXT, members: { type: 'array', items: { type: 'string' }, minItems: 1 } }, ['name', 'topic', 'goal', 'members']),
  annotations: INTERNAL,
  execute: (input, ctx) => withSpawn(ctx, async (spawn) => ok(await spawn.team.openChannel(input as { name: string; topic: string; goal: string; members: string[] }))),
};

export const channelPostTool: ToolDefinition = {
  name: 'channel_post',
  description:
    'Post to a channel; the other members get it right away. Keep it short and put large content in a file. Use kind "decision" for a conclusion '
    + 'and "escalate" for something only the agent that opened the channel can decide.',
  input: object({ channel: TEXT, text: TEXT, kind: KIND }, ['channel', 'text']),
  annotations: INTERNAL,
  execute: (input, ctx) =>
    withSpawn(ctx, async (spawn) => {
      const { channel, text, kind } = input as { channel: string; text: string; kind?: MessageKind };
      return ok(await spawn.team.post(channel, text, kind));
    }),
};

export const channelReadTool: ToolDefinition = {
  name: 'channel_read',
  description: 'Read messages of a channel: the latest ones, or those after a message id, optionally only from one agent or of one kind (e.g. decisions).',
  input: object({ channel: TEXT, after: { type: 'integer', minimum: 0 }, limit: { type: 'integer', minimum: 1, maximum: 100 }, from: { type: 'string' }, kind: KIND }, ['channel']),
  annotations: INTERNAL,
  execute: (input, ctx) =>
    withSpawn(ctx, async (spawn) => {
      const { channel, ...options } = input as { channel: string; after?: number; limit?: number; from?: string; kind?: MessageKind };
      return ok(spawn.team.read(channel, options));
    }),
};

export const channelListTool: ToolDefinition = {
  name: 'channel_list',
  description: 'List channels you can see with their state, message count, latest decisions and escalations, without the conversation itself.',
  input: object({}),
  annotations: INTERNAL,
  execute: (_input, ctx) => withSpawn(ctx, async (spawn) => ok(spawn.team.channels())),
};

export const channelCloseTool: ToolDefinition = {
  name: 'channel_close',
  description: 'Close a channel you opened (or one opened below you) with a resolution: the conclusion, what is left open, and where the results are.',
  input: object({ channel: TEXT, resolution: TEXT }, ['channel', 'resolution']),
  annotations: INTERNAL,
  execute: (input, ctx) =>
    withSpawn(ctx, async (spawn) => {
      const { channel, resolution } = input as { channel: string; resolution: string };
      return ok(await spawn.team.closeChannel(channel, resolution));
    }),
};

export const TEAM_TOOLS: readonly ToolDefinition[] = [teamTool, taskListTool, taskAddTool, taskUpdateTool, channelOpenTool, channelPostTool, channelReadTool, channelListTool, channelCloseTool];
