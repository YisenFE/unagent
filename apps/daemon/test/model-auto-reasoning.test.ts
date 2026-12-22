import type { ModelEvent, ModelRequest } from '@unagent/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ModelAutoProvider, type ModelAutoConfig } from '../src/model-auto.ts';

const OK_SSE = [
  'data: {"type":"response.completed","response":{"id":"r1","status":"completed","output":[],"usage":{"input_tokens":1,"output_tokens":1}}}',
  '',
  'data: [DONE]',
  '',
].join('\n');

const config: ModelAutoConfig = {
  baseUrl: 'http://127.0.0.1/v1',
  model: 'gpt-5-test',
  apiKey: 'k',
  apiKeyEnv: null,
  headers: {},
  includeUsage: true,
  reasoningEffort: null,
  reasoningSummary: null,
  thinking: null,
  structuredOutput: 'json_object',
  webSearch: false,
};

const request: ModelRequest = { system: '', messages: [{ role: 'user', content: 'hi' }], tools: [] };

const drain = async (provider: ModelAutoProvider): Promise<ModelEvent[]> => {
  const events: ModelEvent[] = [];
  for await (const event of provider.stream(request, new AbortController().signal)) events.push(event);
  return events;
};

afterEach(() => vi.unstubAllGlobals());

describe('ModelAutoProvider reasoning degradation latch', () => {
  it('shares the latch across per-step responses providers so later steps skip the 400', async () => {
    const bodies: unknown[] = [];
    const urls: string[] = [];
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      urls.push(String(url));
      bodies.push(JSON.parse(String(init?.body)));
      if (bodies.length === 1) return new Response('bad include', { status: 400 });
      return new Response(OK_SSE, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    });
    vi.stubGlobal('fetch', fetchMock);

    const auto = new ModelAutoProvider(config);
    const first = await drain(auto);
    expect(first.some((event) => event.type === 'finish')).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(urls.every((url) => url.endsWith('/responses'))).toBe(true);

    // Second step builds a fresh responses provider but reuses the shared latch.
    const second = await drain(auto);
    expect(second.some((event) => event.type === 'finish')).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect((bodies[2] as Record<string, unknown>).include).toBeUndefined();
  });
});
