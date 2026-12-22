import type { JsonValue, ToolDefinition, ToolResult } from '@unagent/contracts';

/** Read back per call. Below the projection cap, so what was asked for is not cut again. */
const PAGE_CHARS = 8_000;
const MAX_MATCHES = 20;
const EXCERPT_CHARS = 200;

const failed = (message: string): ToolResult => ({ status: 'error', code: 'failed', message });

const findIn = (text: string, needle: string, from: number): ToolResult => {
  const matches: string[] = [];
  let at = text.indexOf(needle, from);
  while (at >= 0 && matches.length < MAX_MATCHES) {
    const start = Math.max(0, at - EXCERPT_CHARS / 2);
    const end = Math.min(text.length, start + EXCERPT_CHARS);
    matches.push(`${at}: ${text.slice(start, end)}`);
    // The excerpt already shows what follows, so one busy line is not reported over and over.
    at = text.indexOf(needle, Math.max(end, at + needle.length));
  }
  if (matches.length === 0) return { status: 'ok', output: `not found in ${text.length} chars` };
  return { status: 'ok', output: `${matches.join('\n')}${at >= 0 ? '\n[more matches not shown]' : ''}` };
};

/** Reads the part of a long tool result that the context projection left out, without running the tool again. */
export const createReadOutputTool = (maxResultChars: number): ToolDefinition => {
  const page = Math.min(PAGE_CHARS, Math.max(1, Math.floor(maxResultChars * 0.75)));
  return {
    name: 'read_output',
    description: `Read the omitted part of an earlier long tool result by the id in its "omitted" note, instead of running the tool again. Returns up to ${page} chars from \`offset\`, or with \`find\` the offsets and excerpts of that literal text.`,
    input: {
      type: 'object',
      properties: { id: { type: 'integer', minimum: 1 }, offset: { type: 'integer', minimum: 0 }, find: { type: 'string', minLength: 1 } },
      required: ['id'],
      additionalProperties: false,
    },
    annotations: { readOnly: true },
    async execute(input: JsonValue, ctx) {
      const { id, offset = 0, find } = input as { id: number; offset?: number; find?: string };
      const text = await ctx.readResult?.(id) ?? null;
      if (text === null) return failed(`no tool result with id ${id} in this session`);
      if (find !== undefined) return findIn(text, find, offset);
      if (offset >= text.length) return failed(`offset ${offset} is past the end; the result has ${text.length} chars`);
      const end = Math.min(text.length, offset + page);
      return { status: 'ok', output: `[chars ${offset}-${end} of ${text.length}]\n${text.slice(offset, end)}` };
    },
  };
};
