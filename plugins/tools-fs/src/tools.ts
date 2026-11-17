import type { JsonValue, ToolDefinition, ToolResult } from '@unagent/contracts';

const ok = (output: JsonValue): ToolResult => ({ status: 'ok', output });
const failed = (message: string): ToolResult => ({ status: 'error', code: 'failed', message });

const field = <T>(input: JsonValue, key: string): T => (input as Record<string, unknown>)[key] as T;

/** Turns thrown errors (including workspace_escape) into tool results the model can read. */
const guarded = (run: ToolDefinition['execute']): ToolDefinition['execute'] => async (input, ctx) => {
  try {
    return await run(input, ctx);
  } catch (error) {
    return failed(error instanceof Error ? error.message : String(error));
  }
};

export const readFileTool: ToolDefinition = {
  name: 'read_file',
  description: 'Read a UTF-8 text file. Optional 1-based start line and line count.',
  input: {
    type: 'object',
    properties: { path: { type: 'string' }, offset: { type: 'integer', minimum: 1 }, limit: { type: 'integer', minimum: 1 } },
    required: ['path'],
    additionalProperties: false,
  },
  annotations: { readOnly: true },
  execute: guarded(async (input, ctx) => {
    const text = await ctx.fs.readText(field<string>(input, 'path'));
    const offset = field<number | undefined>(input, 'offset');
    const limit = field<number | undefined>(input, 'limit');
    if (offset === undefined && limit === undefined) return ok(text);
    const start = (offset ?? 1) - 1;
    return ok(text.split('\n').slice(start, limit === undefined ? undefined : start + limit).join('\n'));
  }),
};

export const writeFileTool: ToolDefinition = {
  name: 'write_file',
  description: 'Create or overwrite a UTF-8 text file inside the workspace.',
  input: {
    type: 'object',
    properties: { path: { type: 'string' }, content: { type: 'string' } },
    required: ['path', 'content'],
    additionalProperties: false,
  },
  annotations: { destructive: true },
  execute: guarded(async (input, ctx) => {
    const content = field<string>(input, 'content');
    await ctx.fs.writeText(field<string>(input, 'path'), content);
    return ok(`wrote ${Buffer.byteLength(content)} bytes to ${field<string>(input, 'path')}`);
  }),
};

const MAX_GLOB_RESULTS = 500;
const MAX_GREP_MATCHES = 200;

export const globTool: ToolDefinition = {
  name: 'glob',
  description: 'List workspace files matching a glob pattern such as "src/**/*.ts".',
  input: { type: 'object', properties: { pattern: { type: 'string' } }, required: ['pattern'], additionalProperties: false },
  annotations: { readOnly: true },
  execute: guarded(async (input, ctx) => {
    const files = await ctx.fs.glob(field<string>(input, 'pattern'));
    const shown = files.slice(0, MAX_GLOB_RESULTS);
    return ok(files.length > shown.length ? [...shown, `... ${files.length - shown.length} more`] : shown);
  }),
};

export const grepTool: ToolDefinition = {
  name: 'grep',
  description: 'Search file contents with a JavaScript regular expression. Returns "path:line: text" lines.',
  input: {
    type: 'object',
    properties: { pattern: { type: 'string' }, glob: { type: 'string' } },
    required: ['pattern'],
    additionalProperties: false,
  },
  annotations: { readOnly: true },
  execute: guarded(async (input, ctx) => {
    const regex = new RegExp(field<string>(input, 'pattern'));
    const matches: string[] = [];
    for (const file of await ctx.fs.glob(field<string | undefined>(input, 'glob') ?? '**/*')) {
      if (ctx.signal.aborted || matches.length >= MAX_GREP_MATCHES) break;
      const text = await ctx.fs.readText(file).catch(() => null);
      if (text === null || text.includes('\u0000')) continue;
      text.split('\n').forEach((line, index) => {
        if (matches.length < MAX_GREP_MATCHES && regex.test(line)) matches.push(`${file}:${index + 1}: ${line}`);
      });
    }
    return ok(matches.length === 0 ? 'no matches' : matches.join('\n'));
  }),
};

export const FS_TOOLS: readonly ToolDefinition[] = [readFileTool, writeFileTool, globTool, grepTool];
