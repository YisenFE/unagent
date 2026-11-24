import { HarnessError, STORED_PLUGIN_KINDS, type ExecContext, type JsonValue, type MountHandle, type PluginSourceSpec, type StoredPluginKind, type ToolDefinition, type ToolResult } from '@unagent/contracts';

/** The tool through which the model calls a tool of a loaded plugin; the pipeline resolves it to that tool before validation and approval. */
export const PLUGIN_CALL = 'plugin_call';

const handleOf = (ctx: ExecContext): MountHandle => {
  if (ctx.mounts === undefined) throw new HarnessError('contract_violation', 'runtime plugins are not available in this session');
  return ctx.mounts;
};

const ok = (output: JsonValue): ToolResult => ({ status: 'ok', output });

const nameInput = { type: 'object', properties: { name: { type: 'string', description: 'Name from plugin_list.' } }, required: ['name'], additionalProperties: false };

const pluginList: ToolDefinition = {
  name: 'plugin_list',
  description: 'Lists the plugins you can load at runtime, what each is for, and which are loaded. For loaded tool plugins it also gives each tool\'s input schema.',
  input: { type: 'object', properties: {}, additionalProperties: false },
  annotations: { readOnly: true },
  execute: async (_input, ctx) => {
    const handle = handleOf(ctx);
    return ok({ registered: handle.registered(), mounted: handle.mounted() } as unknown as JsonValue);
  },
};

const pluginLoad: ToolDefinition = {
  name: 'plugin_load',
  description: [
    'Loads a plugin from plugin_list into you. A "tools" plugin works at once: call its tools with plugin_call.',
    'An "agentLoop" or "context" plugin replaces your current one when this turn ends.',
    'Agents you start afterwards get the plugins you have loaded. Load only what the task needs.',
  ].join(' '),
  input: nameInput,
  annotations: {},
  execute: async (input, ctx) => ok((await handleOf(ctx).load((input as { name: string }).name)) as unknown as JsonValue),
};

const pluginUnload: ToolDefinition = {
  name: 'plugin_unload',
  description: 'Unloads a plugin you loaded with plugin_load; a replaced loop or context goes back to the default when this turn ends. The default tools cannot be unloaded.',
  input: nameInput,
  annotations: { readOnly: true },
  execute: async (input, ctx) => {
    await handleOf(ctx).unload((input as { name: string }).name);
    return ok('unloaded');
  },
};

const pluginCall: ToolDefinition = {
  name: PLUGIN_CALL,
  description: 'Calls a tool of a loaded tools plugin. `input` must match that tool\'s schema from plugin_load or plugin_list.',
  input: {
    type: 'object',
    properties: {
      plugin: { type: 'string', description: 'Loaded plugin name.' },
      tool: { type: 'string', description: 'Tool name within that plugin.' },
      input: { type: 'object', description: 'Input for that tool.' },
    },
    required: ['plugin', 'tool', 'input'],
    additionalProperties: false,
  },
  annotations: {},
  // The pipeline replaces this call with the plugin's own tool before it runs.
  execute: async () => ({ status: 'error', code: 'unknown_tool', message: 'plugin_call was not resolved to a plugin tool' }),
};

const pluginSearch: ToolDefinition = {
  name: 'plugin_search',
  description: 'Searches plugins saved by earlier agents (latest version of each). Search before writing a new one with plugin_save; every word of `query` must appear in the name, description or whenToUse.',
  input: {
    type: 'object',
    properties: { query: { type: 'string' }, kind: { type: 'string', enum: [...STORED_PLUGIN_KINDS] } },
    additionalProperties: false,
  },
  annotations: { readOnly: true },
  execute: async (input, ctx) => {
    const { query, kind } = input as { query?: string; kind?: StoredPluginKind };
    return ok((await handleOf(ctx).search(query, kind)) as unknown as JsonValue);
  },
};

const pluginSave: ToolDefinition = {
  name: 'plugin_save',
  description: [
    'Saves a plugin you wrote as a new version in the plugin store, so later agents can find it with plugin_search. Saving does not load or run it.',
    'Search first; save only when nothing fits. `source` is one self-contained ES module that may import only node: built-ins (no import(), no require()) and default-exports the plugin.',
    'The user sees the full source when approving.',
  ].join(' '),
  input: {
    type: 'object',
    properties: {
      name: { type: 'string', description: 'Lowercase letters, digits and dashes; saving the same name again adds a version.' },
      kind: { type: 'string', enum: [...STORED_PLUGIN_KINDS] },
      description: { type: 'string', description: 'What it does.' },
      whenToUse: { type: 'string', description: 'When an agent should pick it.' },
      source: { type: 'string' },
    },
    required: ['name', 'kind', 'description', 'whenToUse', 'source'],
    additionalProperties: false,
  },
  annotations: {},
  execute: async (input, ctx) => ok((await handleOf(ctx).save(input as unknown as PluginSourceSpec)) as unknown as JsonValue),
};

/** Kernel tools for registered runtime plugins; only kernel tools receive a MountHandle. */
export const MOUNT_TOOLS: readonly ToolDefinition[] = [pluginList, pluginLoad, pluginUnload, pluginCall];
/** Kernel tools for the plugin store, offered when the profile has a pluginStore. */
export const STORE_TOOLS: readonly ToolDefinition[] = [pluginSearch, pluginSave];
