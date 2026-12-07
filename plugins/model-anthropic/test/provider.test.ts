import type Anthropic from '@anthropic-ai/sdk';
import type { ChatMessage, ModelEvent, ModelRequest } from '@unagent/contracts';
import { describe, expect, it } from 'vitest';
import { AnthropicProvider, echoContent, modelAnthropic, toMessages } from '../src/index.ts';

type Final = Omit<Partial<Anthropic.Beta.Messages.BetaMessage>, 'content' | 'stop_reason'> & { content: unknown[]; stop_reason: string };

/** Stands in for the SDK client: records the request body, replays stream events, returns the final message. */
const fakeClient = (events: unknown[], final: Final) => {
  const calls: Record<string, unknown>[] = [];
  const client = {
    beta: {
      messages: {
        stream(body: Record<string, unknown>) {
          calls.push(body);
          return {
            async *[Symbol.asyncIterator]() {
              yield* events;
            },
            finalMessage: async () => ({ usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 900, cache_creation_input_tokens: 0 }, ...final }),
          };
        },
      },
    },
  };
  return { client: client as unknown as Anthropic, calls };
};

const collect = async (provider: AnthropicProvider, messages: ChatMessage[], extra: Partial<ModelRequest> = {}): Promise<ModelEvent[]> => {
  const out: ModelEvent[] = [];
  const request: ModelRequest = { system: 'sys', messages, tools: [{ name: 'echo', description: 'd', input: { type: 'object' } }], ...extra };
  for await (const event of provider.stream(request, new AbortController().signal)) out.push(event);
  return out;
};

const provider = (client: Anthropic, effort: 'high' | null = 'high') =>
  new AnthropicProvider({ model: 'claude-opus-5-5', apiKey: 'k', baseUrl: undefined, maxTokens: 64_000, effort, fallbacks: true, webSearchMaxUses: 5, client });

const thinking = { type: 'thinking', thinking: 'plan', signature: 'sig-1' };
const toolUse = { type: 'tool_use', id: 'toolu_1', name: 'echo', input: { text: 'hi' } };

describe('model-anthropic', () => {
  it('streams text and thinking, reports usage with cache reads, and returns the signed blocks', async () => {
    const { client, calls } = fakeClient([
      { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'plan' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'sig-1' } },
      { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"te' } },
    ], { content: [thinking, toolUse], stop_reason: 'tool_use' });
    const events = await collect(provider(client), [{ role: 'user', content: 'go' }]);
    expect(events).toEqual([
      { type: 'reasoning.delta', text: 'plan' },
      { type: 'usage', input: 1_000, output: 20, cached: 900 },
      { type: 'tool.call', id: 'toolu_1', name: 'echo', args: { text: 'hi' } },
      { type: 'message.raw', provider: 'anthropic', content: [thinking, toolUse] },
      { type: 'finish', reason: 'tool_use' },
    ]);
    expect(calls[0]).toMatchObject({
      model: 'claude-opus-5-5', max_tokens: 64_000, cache_control: { type: 'ephemeral' }, system: 'sys',
      thinking: { type: 'adaptive', display: 'summarized' }, output_config: { effort: 'high' },
      betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default',
      tools: [{ name: 'echo', eager_input_streaming: true }],
    });
  });

  it('lets a request choose the effort and sends it as output_config.effort', async () => {
    const { client, calls } = fakeClient([], { content: [], stop_reason: 'end_turn' });
    await collect(provider(client, 'high'), [{ role: 'user', content: 'go' }], { reasoningEffort: 'low' });
    expect(calls[0]).toMatchObject({ output_config: { effort: 'low' } });
    // A null override means "no session override": the configured effort still applies.
    await collect(provider(client, 'high'), [{ role: 'user', content: 'go' }], { reasoningEffort: null });
    expect(calls[1]).toMatchObject({ output_config: { effort: 'high' } });
  });

  it('sends Claude blocks back unchanged and groups tool results in one user message', () => {
    const history: ChatMessage[] = [
      { role: 'user', content: 'go' },
      { role: 'assistant', content: '', toolCalls: [{ id: 'toolu_1' as never, name: 'echo', args: { text: 'hi' } }], raw: { provider: 'anthropic', content: [thinking, toolUse] } },
      { role: 'tool', callId: 'toolu_1' as never, content: 'ok' },
      { role: 'assistant', content: 'from another model', toolCalls: [], raw: { provider: 'openai-compat', content: [] } },
    ];
    expect(toMessages(history)).toEqual([
      { role: 'user', content: 'go' },
      { role: 'assistant', content: [thinking, toolUse] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'ok' }] },
      { role: 'assistant', content: [{ type: 'text', text: 'from another model' }] },
    ]);
  });

  it('normalizes malformed string tool args to an object when replaying another provider history', () => {
    // Same poisoned-history regression as the OpenAI-compat adapter: a truncated
    // call is logged with raw string args and must not reach tool_use.input as a
    // string (the Messages API requires an object).
    const history: ChatMessage[] = [
      { role: 'user', content: 'write it' },
      { role: 'assistant', content: '', toolCalls: [{ id: 'toolu_bad' as never, name: 'write_file', args: '{"path":"a.rs","content":"fn ' }] },
      { role: 'tool', callId: 'toolu_bad' as never, content: '[error:invalid_input] input must be object' },
    ];
    const messages = toMessages(history);
    const assistantContent = messages[1]?.content;
    expect(Array.isArray(assistantContent)).toBe(true);
    const block = (assistantContent as { type: string; input: unknown }[])[0];
    expect(block).toMatchObject({ type: 'tool_use', name: 'write_file', input: {} });
  });

  it('drops declined blocks before the last fallback block and keeps the block in place', () => {
    const fallback = { type: 'fallback', from: {}, to: {}, trigger: {} };
    const content = [{ type: 'text', text: 'a' }, thinking, toolUse, fallback, { ...thinking, signature: 'sig-2' }] as never[];
    expect(echoContent(content).map((block: { type: string }) => block.type)).toEqual(['text', 'fallback', 'thinking']);
  });

  it('never runs a tool call cut off by the output limit, and does not echo a refused turn', async () => {
    const cut = fakeClient([], { content: [toolUse], stop_reason: 'max_tokens' });
    await expect(collect(provider(cut.client), [{ role: 'user', content: 'go' }])).rejects.toThrow(/output limit/);
    const refused = fakeClient([], { content: [toolUse], stop_reason: 'refusal' });
    const events = await collect(provider(refused.client, null), [{ role: 'user', content: 'go' }]);
    expect(events.map((event) => event.type)).toEqual(['usage', 'finish']);
    expect(refused.calls[0]).not.toHaveProperty('output_config');
  });

  it('offers server web search only when the request lists it, with its use cap', async () => {
    const { client, calls } = fakeClient([], { content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn' });
    const claude = provider(client);
    expect(claude.serverTools).toEqual(['web_search']);
    const run = async (serverTools?: string[]) => {
      for await (const _event of claude.stream({ system: '', messages: [{ role: 'user', content: 'hi' }], tools: [], ...(serverTools === undefined ? {} : { serverTools }) }, new AbortController().signal)) void _event;
      return calls.at(-1)?.tools;
    };
    expect(await run()).toBeUndefined();
    expect(await run(['web_search'])).toEqual([{ type: 'web_search_20250305', name: 'web_search', max_uses: 5 }]);
    expect(new AnthropicProvider({ model: 'm', apiKey: 'k', baseUrl: undefined, maxTokens: 1, effort: null, fallbacks: false, webSearchMaxUses: 0, client }).serverTools).toEqual([]);
  });

  it('validates its config without echoing secrets', () => {
    expect(modelAnthropic.resolveConfig({})).toMatchObject({ model: 'claude-opus-5-5', effort: null, fallbacks: true, maxTokens: 64_000 });
    expect(() => modelAnthropic.resolveConfig({ effort: 'huge' })).toThrow(/effort/);
    expect(() => modelAnthropic.resolveConfig({ apiKey: 42 })).toThrow(/"apiKey" must be a non-empty string/);
  });
});
