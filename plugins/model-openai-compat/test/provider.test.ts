import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ModelEvent, ModelRequest } from '@unagent/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import { OpenAiCompatProvider } from '../src/index.ts';
import { BROKEN_ARGS, OPENAI_STYLE, VLLM_STYLE } from './fixtures.ts';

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

const collect = async (provider: OpenAiCompatProvider): Promise<ModelEvent[]> => {
  const events: ModelEvent[] = [];
  for await (const event of provider.stream(request, new AbortController().signal)) events.push(event);
  return events;
};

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

  it('reports HTTP errors without leaking the key', async () => {
    const { url } = await serve('{"error":"bad key"}', 401);
    await expect(collect(provider(url))).rejects.toThrow(/HTTP 401: \{"error":"bad key"\}/);
  });
});
