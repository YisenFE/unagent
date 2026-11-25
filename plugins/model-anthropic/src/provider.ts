import Anthropic from '@anthropic-ai/sdk';
import type { FinishReason, JsonValue, ModelEvent, ModelProvider, ModelRequest } from '@unagent/contracts';
import { PROVIDER, toJson, toMessages, toTools } from './mapping.ts';

export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export interface AnthropicOptions {
  model: string;
  /** `undefined` lets the SDK resolve credentials (ANTHROPIC_API_KEY, an `ant auth login` profile, ...). */
  apiKey: string | undefined;
  baseUrl: string | undefined;
  maxTokens: number;
  /** `null` leaves the model default (`medium` on Claude Opus 5.5). */
  effort: Effort | null;
  /** Server-side refusal fallbacks; only the Claude API accepts them. */
  fallbacks: boolean;
  /** For tests. */
  client?: Anthropic;
}

const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

type StreamParams = Parameters<Anthropic['beta']['messages']['stream']>[0];

const finishOf = (stop: string | null): FinishReason => {
  if (stop === 'tool_use') return 'tool_use';
  if (stop === 'max_tokens' || stop === 'model_context_window_exceeded') return 'length';
  if (stop === 'refusal') return 'filtered';
  return 'stop';
};

/**
 * Streams one Messages API request. Thinking is adaptive with summaries shown;
 * every content block, signed thinking included, is returned as `message.raw`
 * so the next request can send it back unchanged.
 */
export class AnthropicProvider implements ModelProvider {
  readonly id: string;
  readonly displayName: string;
  readonly reasoning: string;
  private readonly options: AnthropicOptions;
  private readonly client: Anthropic;

  constructor(options: AnthropicOptions) {
    this.options = options;
    this.id = `anthropic:${options.model}`;
    this.displayName = options.model;
    this.reasoning = options.effort ?? 'default';
    this.client = options.client ?? new Anthropic({
      ...(options.apiKey === undefined ? {} : { apiKey: options.apiKey }),
      ...(options.baseUrl === undefined ? {} : { baseURL: options.baseUrl }),
    });
  }

  private body(request: ModelRequest): StreamParams {
    const { model, maxTokens, effort, fallbacks } = this.options;
    return {
      model,
      max_tokens: maxTokens,
      // Caches the longest stable prefix (tools, system, history) on every request.
      cache_control: { type: 'ephemeral' },
      ...(request.system === '' ? {} : { system: request.system }),
      messages: toMessages(request.messages),
      ...(request.tools.length === 0 ? {} : { tools: toTools(request.tools) }),
      thinking: { type: 'adaptive', display: 'summarized' },
      ...(effort === null ? {} : { output_config: { effort } }),
      ...(fallbacks ? { betas: [FALLBACK_BETA], fallbacks: 'default' as const } : {}),
    };
  }

  async *stream(request: ModelRequest, signal: AbortSignal): AsyncIterable<ModelEvent> {
    const stream = this.client.beta.messages.stream(this.body(request), { signal });
    for await (const event of stream) {
      if (event.type !== 'content_block_delta') continue;
      if (event.delta.type === 'text_delta') yield { type: 'text.delta', text: event.delta.text };
      else if (event.delta.type === 'thinking_delta' && event.delta.thinking !== '') yield { type: 'reasoning.delta', text: event.delta.thinking };
    }
    yield* this.finish(await stream.finalMessage());
  }

  private *finish(message: Anthropic.Beta.Messages.BetaMessage): Generator<ModelEvent> {
    const { usage } = message;
    const cacheRead = usage.cache_read_input_tokens ?? 0;
    // `input` counts the whole prompt, cached parts included, like the other providers.
    yield { type: 'usage', input: usage.input_tokens + cacheRead + (usage.cache_creation_input_tokens ?? 0), output: usage.output_tokens, cached: cacheRead };
    const finish = finishOf(message.stop_reason);
    const toolUses = message.content.filter((block) => block.type === 'tool_use');
    // A tool call cut off by the output limit may parse into a wrong but valid input; never run it.
    if (finish === 'length' && toolUses.length > 0) throw new Error('the model hit its output limit in the middle of a tool call');
    if (finish === 'filtered') {
      // A refused turn is not echoed back as Claude blocks: its tool calls never ran.
      yield { type: 'finish', reason: finish };
      return;
    }
    for (const block of toolUses) yield { type: 'tool.call', id: block.id, name: block.name, args: (toJson([block.input]) as JsonValue[])[0] ?? {} };
    yield { type: 'message.raw', provider: PROVIDER, content: toJson(message.content) };
    yield { type: 'finish', reason: finish };
  }
}
