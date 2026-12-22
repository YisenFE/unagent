import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ModelRequestError, type ModelProvider, type ModelRequest } from '@unagent/contracts';
import { AnthropicProvider } from '@unagent/plugin-model-anthropic';
import { OpenAiCompatProvider } from '@unagent/plugin-model-openai-compat';
import { OpenAiResponsesProvider } from '@unagent/plugin-model-openai-responses';
import { afterEach, describe, expect, it } from 'vitest';
import { ModelAutoProvider } from '../src/model-auto.ts';

// Real HTTP and the real SDK: what they throw is exactly what the classification depends on.

const servers: Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
  }
});

type Answer = (response: ServerResponse, path: string) => void;

const listen = async (answer: Answer): Promise<{ base: string; paths: string[] }> => {
  const paths: string[] = [];
  const server = createServer((request, response) => {
    request.resume();
    request.on('end', () => {
      paths.push(request.url ?? '');
      answer(response, request.url ?? '');
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, paths };
};

const PROVIDERS: Record<string, (base: string) => ModelProvider> = {
  compat: (base) => new OpenAiCompatProvider({ baseUrl: base, model: 'm', apiKey: 'k', headers: {}, includeUsage: true }),
  responses: (base) => new OpenAiResponsesProvider({ baseUrl: base, model: 'm', apiKey: 'k', headers: {}, includeUsage: true }),
  anthropic: (base) => new AnthropicProvider({ baseUrl: base, model: 'm', apiKey: 'k', maxTokens: 100, effort: null, fallbacks: false, webSearchMaxUses: 0 }),
};

const failureOf = async (provider: ModelProvider): Promise<unknown> => {
  const request: ModelRequest = { system: '', messages: [{ role: 'user', content: 'hi' }], tools: [] };
  try {
    for await (const event of provider.stream(request, new AbortController().signal)) void event;
  } catch (error) {
    return error;
  }
  return undefined;
};

const status = (code: number, headers: Record<string, string> = {}, message = 'no'): Answer => (response) => {
  response.writeHead(code, { 'content-type': 'application/json', ...headers });
  response.end(JSON.stringify({ error: { message } }));
};

describe.each(Object.keys(PROVIDERS))('model errors of %s', (name) => {
  const run = async (answer: Answer): Promise<{ error: unknown; requests: number }> => {
    const { base, paths } = await listen(answer);
    return { error: await failureOf(PROVIDERS[name]!(base)), requests: paths.length };
  };

  it('tells passing failures from lasting ones, with one request each', async () => {
    const [overloaded, limited, quota, unauthorized] = await Promise.all([
      run(status(503)),
      run(status(429, { 'retry-after': '7' })),
      run(status(429, {}, 'insufficient_quota')),
      run(status(401)),
    ]);
    expect(overloaded).toMatchObject({ error: { status: 503, transient: true }, requests: 1 });
    expect(limited).toMatchObject({ error: { status: 429, transient: true, retryAfterMs: 7_000 }, requests: 1 });
    expect(quota).toMatchObject({ error: { transient: false } });
    expect(unauthorized).toMatchObject({ error: { status: 401, transient: false }, requests: 1 });
  });

  it('treats a connection that is refused or breaks off as passing', async () => {
    const reset = await run((response) => response.socket?.destroy());
    const cut = await run((response) => {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.write('event: ping\ndata: {"type":"ping"}\n\n');
      setTimeout(() => response.socket?.destroy(), 20);
    });
    for (const { error } of [reset, cut]) {
      expect(error).toBeInstanceOf(ModelRequestError);
      expect(error).toMatchObject({ transient: true });
    }
  });
});

const event = (data: object): string => `${'type' in data ? `event: ${String(data.type)}\n` : ''}data: ${JSON.stringify(data)}\n\n`;

/** The first half of a reply, as each protocol streams it. */
const HALF: Record<string, string> = {
  compat: event({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'c', function: { name: 'shell', arguments: '{"command":"ls"}' } }] }, finish_reason: null }] }),
  responses: event({ type: 'response.output_text.delta', delta: 'half an ans' }),
  anthropic: event({ type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', model: 'm', content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } }),
};

describe.each(Object.keys(HALF))('a reply of %s that stops half way', (name) => {
  it('is a passing failure, not an answer, even when the connection closes normally', async () => {
    const { base } = await listen((response) => {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end(HALF[name]);
    });
    expect(await failureOf(PROVIDERS[name]!(base))).toMatchObject({ transient: true, message: expect.stringContaining('ended before it was complete') });
  });
});

describe('model errors of the auto provider', () => {
  it('reports the passing /responses failure when the endpoint has no chat route', async () => {
    const { base, paths } = await listen((response, path) => status(path === '/responses' ? 503 : 404)(response, path));
    const provider = new ModelAutoProvider({
      baseUrl: base, model: 'm', apiKey: 'k', apiKeyEnv: null, headers: {}, includeUsage: true,
      reasoningEffort: null, reasoningSummary: null, thinking: null, structuredOutput: 'json_object', webSearch: false,
    });
    expect(await failureOf(provider)).toMatchObject({ status: 503, transient: true });
    expect(paths).toEqual(['/responses', '/chat/completions']);
  });
});
