import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ModelEvent, ModelRequest } from '@unagent/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import { OpenAiCompatProvider } from '../src/index.ts';
import { BROKEN_ARGS, DEEPSEEK_SEARCH, DEEPSEEK_SERVER_STEPS, DEEPSEEK_THINKING, DEEPSEEK_USAGE, OPENAI_STYLE, VLLM_STYLE } from './fixtures.ts';

let server: Server | undefined;
afterEach(() => new Promise<void>((resolve) => (server === undefined ? resolve() : server.close(() => resolve()))));

const readBody = async (req: IncomingMessage): Promise<Record<string, unknown>> => {
  let body = '';
  for await (const chunk of req) body += String(chunk);
  return JSON.parse(body) as Record<string, unknown>;
};

/** Serves `body` in small pieces so chunk boundaries split SSE lines. */
const serve = async (body: string, status = 200): Promise<{ url: string; received: Record<string, unknown>[]; auth: (string | undefined)[] }> => {
  const received: Record<string, unknown>[] = [];
  const auth: (string | undefined)[] = [];
  server = createServer((req, res) => {
    void readBody(req).then((json) => {
      received.push(json);
      auth.push(req.headers.authorization);
      res.writeHead(status, { 'content-type': status === 200 ? 'text/event-stream' : 'application/json' });
      for (let index = 0; index < body.length; index += 7) res.write(body.slice(index, index + 7));
      res.end();
    });
  });
  await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, received, auth };
};

const request: ModelRequest = {
  system: 'sys',
  messages: [{ role: 'user', content: 'hi' }, { role: 'assistant', content: '', toolCalls: [{ id: 'x' as never, name: 'glob', args: { pattern: '*' } }] }, { role: 'tool', callId: 'x' as never, content: 'a.txt' }],
  tools: [{ name: 'read_file', description: 'read', input: { type: 'object' } }],
};

const collectRequest = async (provider: OpenAiCompatProvider, sent: ModelRequest): Promise<ModelEvent[]> => {
  const events: ModelEvent[] = [];
  for await (const event of provider.stream(sent, new AbortController().signal)) events.push(event);
  return events;
};

const collect = (provider: OpenAiCompatProvider): Promise<ModelEvent[]> => collectRequest(provider, request);

const provider = (url: string): OpenAiCompatProvider =>
  new OpenAiCompatProvider({ baseUrl: url, model: 'm1', apiKey: 'k-test', headers: { 'x-extra': '1' }, includeUsage: true });

describe('OpenAiCompatProvider', () => {
  it('maps the request and parses an OpenAI-style stream', async () => {
    const { url, received, auth } = await serve(OPENAI_STYLE);
    expect(await collect(provider(url))).toEqual([
      { type: 'text.delta', text: 'Let me ' },
      { type: 'text.delta', text: 'check.' },
      { type: 'usage', input: 12, output: 7, cached: 4 },
      { type: 'tool.call', id: 'call_abc', name: 'read_file', args: { path: 'a.txt' } },
      { type: 'finish', reason: 'tool_use' },
    ]);
    expect(auth).toEqual(['Bearer k-test']);
    expect(received[0]).toMatchObject({
      model: 'm1',
      stream: true,
      stream_options: { include_usage: true },
      messages: [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: null, tool_calls: [{ id: 'x', type: 'function', function: { name: 'glob', arguments: '{"pattern":"*"}' } }] },
        { role: 'tool', tool_call_id: 'x', content: 'a.txt' },
      ],
      tools: [{ type: 'function', function: { name: 'read_file', description: 'read', parameters: { type: 'object' } } }],
    });
  });

  it('sends a per-request reasoning_effort override, falling back to the configured one', async () => {
    const { url, received } = await serve(OPENAI_STYLE);
    const provider = new OpenAiCompatProvider({ baseUrl: url, model: 'm1', apiKey: 'k', headers: {}, includeUsage: true, reasoningEffort: 'low' });
    await collectRequest(provider, { ...request, reasoningEffort: 'max' });
    expect(received[0]).toMatchObject({ reasoning_effort: 'max' });
    await collectRequest(provider, { ...request, reasoningEffort: null });
    expect(received[1]).toMatchObject({ reasoning_effort: 'low' });
  });

  it('parses a vLLM/DeepSeek-style stream with CRLF and interleaved calls', async () => {
    const { url } = await serve(VLLM_STYLE);
    const events = await collect(provider(url));
    expect(events.filter((event) => event.type === 'tool.call')).toEqual([
      { type: 'tool.call', id: 'c1', name: 'read_file', args: { path: 'b' } },
      { type: 'tool.call', id: 'c2', name: 'glob', args: { pattern: '*.ts' } },
    ]);
    expect(events).toContainEqual({ type: 'usage', input: 30, output: 9 });
    expect(events.at(-1)).toEqual({ type: 'finish', reason: 'tool_use' });
  });

  it('passes invalid argument JSON through as a string for schema validation to reject', async () => {
    const { url } = await serve(BROKEN_ARGS);
    expect(await collect(provider(url))).toContainEqual({ type: 'tool.call', id: 'c1', name: 'read_file', args: '{"path":' });
  });

  it('normalizes malformed string args when replaying history so the endpoint receives object arguments', async () => {
    // Regression for HTTP 400 "v65 tool calls require a name and object arguments":
    // a truncated write_file call is logged with its raw argument string; replaying
    // it must not JSON.stringify that string a second time.
    const { url, received } = await serve(OPENAI_STYLE);
    const poisoned: ModelRequest = {
      ...request,
      messages: [
        { role: 'user', content: 'write it' },
        {
          role: 'assistant',
          content: '',
          toolCalls: [{ id: 'call_bad' as never, name: 'write_file', args: '{"path":"markdown.rs","content":"fn x() {' }],
        },
        { role: 'tool', callId: 'call_bad' as never, content: '[error:invalid_input] input must be object' },
      ],
    };
    await collectRequest(provider(url), poisoned);
    const sentMessages = received[0]?.messages as Record<string, unknown>[];
    const assistant = sentMessages[2] as {
      tool_calls: { function: { arguments: string } }[];
    };
    const wireArguments = assistant.tool_calls[0]?.function.arguments ?? '';
    expect(wireArguments).toBe('{}');
    expect(JSON.parse(wireArguments)).toEqual({});
  });

  it('re-encodes a valid JSON-object argument string without double encoding', async () => {
    const { url, received } = await serve(OPENAI_STYLE);
    const stringArgs: ModelRequest = {
      ...request,
      messages: [
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: '', toolCalls: [{ id: 'call_str' as never, name: 'glob', args: '{"pattern":"*"}' }] },
        { role: 'tool', callId: 'call_str' as never, content: 'a.txt' },
      ],
    };
    await collectRequest(provider(url), stringArgs);
    const sentMessages = received[0]?.messages as Record<string, unknown>[];
    const assistant = sentMessages[2] as {
      tool_calls: { function: { arguments: string } }[];
    };
    expect(assistant.tool_calls[0]?.function.arguments).toBe('{"pattern":"*"}');
    expect(JSON.parse(assistant.tool_calls[0]?.function.arguments ?? '')).toEqual({ pattern: '*' });
  });

  it('reports HTTP errors without leaking the key', async () => {
    const { url } = await serve('{"error":"bad key"}', 401);
    await expect(collect(provider(url))).rejects.toThrow(/HTTP 401: \{"error":"bad key"\}/);
  });

  it('reads DeepSeek cache-hit and reasoning token counts', async () => {
    const { url } = await serve(DEEPSEEK_USAGE);
    expect(await collect(provider(url))).toContainEqual({ type: 'usage', input: 1000, output: 50, cached: 800, reasoning: 30 });
    expect(provider(url).displayName).toBe('m1');
  });

  it('streams reasoning_content as reasoning deltas and sends earlier reasoning back', async () => {
    const { url, received } = await serve(DEEPSEEK_THINKING);
    const withReasoning: ModelRequest = {
      ...request,
      messages: [
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: '', reasoning: 'Plan: glob.', toolCalls: [{ id: 'x' as never, name: 'glob', args: { pattern: '*' } }] },
        { role: 'tool', callId: 'x' as never, content: 'a.txt' },
        { role: 'assistant', content: 'Done.', reasoning: 'Answer now.', toolCalls: [] },
      ],
    };
    const events: ModelEvent[] = [];
    for await (const event of provider(url).stream(withReasoning, new AbortController().signal)) events.push(event);
    expect(events.slice(0, 3)).toEqual([
      { type: 'reasoning.delta', text: 'Need the ' },
      { type: 'reasoning.delta', text: 'file first.' },
      { type: 'text.delta', text: 'Reading.' },
    ]);
    const messages = received[0]?.messages as Record<string, unknown>[];
    expect(messages[2]).toMatchObject({ role: 'assistant', content: null, reasoning_content: 'Plan: glob.' });
    expect(messages[4]).toEqual({ role: 'assistant', content: 'Done.', reasoning_content: 'Answer now.' });
    expect(messages[1]).not.toHaveProperty('reasoning_content');
  });

  it('declares DeepSeek web tools only when enabled and listed, logs the steps and sends them back', async () => {
    const { url, received } = await serve(DEEPSEEK_SEARCH);
    const deepseek = new OpenAiCompatProvider({ baseUrl: url, model: 'deepseek-flash', apiKey: 'k', headers: {}, includeUsage: true, webSearch: true });
    expect(deepseek.serverTools).toEqual(['web_search']);
    const events: ModelEvent[] = [];
    for await (const event of deepseek.stream({ ...request, serverTools: ['web_search'] }, new AbortController().signal)) events.push(event);
    expect(received[0]?.tools).toEqual(expect.arrayContaining([{ type: 'deepseek_web_search' }, { type: 'deepseek_read_url' }]));
    expect(events).toContainEqual({ type: 'message.raw', provider: 'deepseek-server-tools', content: DEEPSEEK_SERVER_STEPS });
    expect(events.at(-1)).toEqual({ type: 'finish', reason: 'stop' });

    const again = await serve(DEEPSEEK_SEARCH);
    const next = new OpenAiCompatProvider({ baseUrl: again.url, model: 'deepseek-flash', apiKey: 'k', headers: {}, includeUsage: true, webSearch: true });
    const history: ModelRequest = {
      ...request,
      messages: [
        { role: 'user', content: 'look it up' },
        { role: 'assistant', content: 'Found it.', toolCalls: [], raw: { provider: 'deepseek-server-tools', content: DEEPSEEK_SERVER_STEPS as never } },
        { role: 'user', content: 'more' },
      ],
    };
    for await (const _event of next.stream(history, new AbortController().signal)) void _event;
    const sent = again.received[0];
    expect((sent?.messages as Record<string, unknown>[]).find((m) => m.role === 'assistant')).toEqual({ role: 'assistant', content: 'Found it.', server_tool_calls: DEEPSEEK_SERVER_STEPS });
    // Not listed by the kernel (denied for the session): not declared.
    expect(sent?.tools).not.toEqual(expect.arrayContaining([{ type: 'deepseek_web_search' }]));
    expect(new OpenAiCompatProvider({ baseUrl: url, model: 'm', apiKey: 'k', headers: {}, includeUsage: true }).serverTools).toEqual([]);
  });
});
