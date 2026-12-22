import type { ModelEvent, ModelRequest } from '@unagent/contracts';
import { describe, expect, it, vi } from 'vitest';
import { OpenAiResponsesProvider, ResponsesHttpError } from '../src/provider.ts';
import { RESPONSES_PROVIDER } from '../src/reasoning.ts';

const MODEL = 'gpt-5-test';

const OK_SSE = [
  'data: {"type":"response.output_item.done","item":{"id":"rs_1","type":"reasoning","encrypted_content":"enc-new","summary":[]}}',
  '',
  'data: {"type":"response.completed","response":{"id":"resp_1","status":"completed","output":[{"id":"rs_1","type":"reasoning","encrypted_content":"enc-new"}],"usage":{"input_tokens":3,"output_tokens":4}}}',
  '',
  'data: [DONE]',
  '',
].join('\n');

const reasoningRequest = (): ModelRequest =>
  ({
    system: '',
    messages: [
      { role: 'user', content: 'do it' },
      {
        role: 'assistant',
        content: '',
        toolCalls: [{ id: 'call_old' as never, name: 'read_file', args: {} }],
        raw: { provider: RESPONSES_PROVIDER, content: { model: MODEL, items: [{ id: 'rs_old', type: 'reasoning', encrypted_content: 'enc-old' }] } },
      },
      { role: 'tool', callId: 'call_old' as never, content: 'result' },
    ],
    tools: [],
  }) as unknown as ModelRequest;

const drain = async (provider: OpenAiResponsesProvider, request: ModelRequest): Promise<ModelEvent[]> => {
  const events: ModelEvent[] = [];
  for await (const event of provider.stream(request, new AbortController().signal)) events.push(event);
  return events;
};

const provider = (fetchMock: typeof fetch, onWarn: (message: string) => void) =>
  new OpenAiResponsesProvider({
    baseUrl: 'http://127.0.0.1/v1',
    model: MODEL,
    apiKey: 'k',
    headers: {},
    includeUsage: true,
    fetch: fetchMock,
    warn: onWarn,
  });

describe('OpenAiResponsesProvider reasoning 400 adaptive degradation', () => {
  it('retries once without include and without replaying raw reasoning, then latches', async () => {
    const bodies: Record<string, unknown>[] = [];
    const warn = vi.fn();
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      if (bodies.length === 1) {
        return new Response('Unknown parameter: "include"', { status: 400 });
      }
      return new Response(OK_SSE, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }) as unknown as typeof fetch;

    const p = provider(fetchMock, warn);
    const first = await drain(p, reasoningRequest());

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toMatch(/400/);

    // First attempt: include requested and prior reasoning raw replayed before the call.
    expect(bodies[0]?.include).toEqual(['reasoning.encrypted_content']);
    const firstInput = JSON.stringify(bodies[0]?.input);
    expect(firstInput).toContain('enc-old');
    expect(firstInput.indexOf('reasoning')).toBeLessThan(firstInput.indexOf('function_call'));

    // Retry: both fidelity features removed.
    expect(bodies[1]?.include).toBeUndefined();
    const retryInput = JSON.stringify(bodies[1]?.input);
    expect(retryInput).not.toContain('enc-old');
    expect(retryInput).toContain('function_call');

    // The successful stream still yields the freshly aggregated raw + finish.
    expect(first.some((event) => event.type === 'finish')).toBe(true);
    expect(first.some((event) => event.type === 'message.raw')).toBe(true);

    // Second step on the same provider: latch means a single, already-degraded request.
    const second = await drain(p, reasoningRequest());
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(bodies[2]?.include).toBeUndefined();
    expect(JSON.stringify(bodies[2]?.input)).not.toContain('enc-old');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(second.some((event) => event.type === 'finish')).toBe(true);
  });

  it('does not retry on non-400 errors and does not latch', async () => {
    const warn = vi.fn();
    const fetchMock = vi.fn(async () => new Response('boom', { status: 500 })) as unknown as typeof fetch;
    const p = provider(fetchMock, warn);
    await expect(drain(p, reasoningRequest())).rejects.toBeInstanceOf(ResponsesHttpError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalled();
  });

  it('throws after the degraded retry also fails with 400 and keeps the latch', async () => {
    const warn = vi.fn();
    const fetchMock = vi.fn(async () => new Response('still bad', { status: 400 })) as unknown as typeof fetch;
    const p = provider(fetchMock, warn);
    await expect(drain(p, reasoningRequest())).rejects.toBeInstanceOf(ResponsesHttpError);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
