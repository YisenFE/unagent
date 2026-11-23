import type { FinishReason, ModelEvent, ModelProvider, ModelRequest } from '@unagent/contracts';
import { buildBody, mapFinish, parseArguments, type ThinkingOptions } from './mapping.ts';
import { readSseData } from './sse.ts';

export interface OpenAiCompatOptions {
  baseUrl: string;
  model: string;
  apiKey: string | undefined;
  headers: Record<string, string>;
  includeUsage: boolean;
  thinking?: ThinkingOptions['thinking'];
  reasoningEffort?: string | null;
  fetch?: typeof fetch;
}

const reasoningLabel = (options: OpenAiCompatOptions): string | undefined => {
  if (options.thinking === 'disabled') return 'off';
  if (options.reasoningEffort !== undefined && options.reasoningEffort !== null) return options.reasoningEffort;
  return options.thinking === 'enabled' ? 'on' : undefined;
};

interface Chunk {
  choices?: {
    /** `reasoning_content` is DeepSeek's thinking stream; some servers (vLLM) call it `reasoning`. */
    delta?: { content?: string | null; reasoning_content?: string | null; reasoning?: string | null; tool_calls?: DeltaToolCall[] };
    finish_reason?: string | null;
  }[];
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    prompt_tokens_details?: { cached_tokens?: number } | null;
    /** DeepSeek reports cache hits under this name as well. */
    prompt_cache_hit_tokens?: number;
    completion_tokens_details?: { reasoning_tokens?: number } | null;
  } | null;
  error?: { message?: string };
}

interface DeltaToolCall {
  index?: number;
  id?: string;
  function?: { name?: string; arguments?: string };
}

interface PendingCall {
  id: string;
  name: string;
  args: string;
}

/** Tool call fragments are keyed by `index`; id and name usually arrive only in the first fragment. */
const mergeToolCall = (pending: Map<number, PendingCall>, delta: DeltaToolCall): void => {
  const index = delta.index ?? pending.size;
  const current = pending.get(index) ?? { id: '', name: '', args: '' };
  if (delta.id !== undefined && delta.id !== '') current.id = delta.id;
  if (delta.function?.name !== undefined) current.name += delta.function.name;
  if (delta.function?.arguments !== undefined) current.args += delta.function.arguments;
  pending.set(index, current);
};

const errorText = async (response: Response): Promise<string> => {
  const body = await response.text().catch(() => '');
  return `model endpoint returned HTTP ${response.status}: ${body.slice(0, 500)}`;
};

interface StreamState {
  pending: Map<number, PendingCall>;
  finish: FinishReason | undefined;
}

const usageEvent = (usage: NonNullable<Chunk['usage']>): ModelEvent => {
  const cached = usage.prompt_tokens_details?.cached_tokens ?? usage.prompt_cache_hit_tokens;
  const reasoning = usage.completion_tokens_details?.reasoning_tokens;
  return {
    type: 'usage',
    input: usage.prompt_tokens ?? 0,
    output: usage.completion_tokens ?? 0,
    ...(cached === undefined ? {} : { cached }),
    ...(reasoning === undefined ? {} : { reasoning }),
  };
};

type Choice = NonNullable<Chunk['choices']>[number];

/** Text and thinking deltas of one choice; tool call fragments are merged into `state`. */
const choiceEvents = (choice: Choice, state: StreamState): ModelEvent[] => {
  const events: ModelEvent[] = [];
  const thinking = choice.delta?.reasoning_content ?? choice.delta?.reasoning;
  if (typeof thinking === 'string' && thinking !== '') events.push({ type: 'reasoning.delta', text: thinking });
  const content = choice.delta?.content;
  if (typeof content === 'string' && content !== '') events.push({ type: 'text.delta', text: content });
  for (const call of choice.delta?.tool_calls ?? []) mergeToolCall(state.pending, call);
  state.finish = mapFinish(choice.finish_reason) ?? state.finish;
  return events;
};

/** Events carried by one chunk; tool call fragments are buffered in `state` until the stream ends. */
const chunkEvents = (chunk: Chunk, state: StreamState): ModelEvent[] => {
  if (chunk.error !== undefined) throw new Error(`model stream error: ${chunk.error.message ?? 'unknown'}`);
  const events = (chunk.choices ?? []).flatMap((choice) => choiceEvents(choice, state));
  if (chunk.usage) events.push(usageEvent(chunk.usage));
  return events;
};

const closingEvents = (state: StreamState): ModelEvent[] => [
  ...[...state.pending.entries()]
    .sort(([a], [b]) => a - b)
    .map(([, call]): ModelEvent => ({ type: 'tool.call', id: call.id, name: call.name, args: parseArguments(call.args) })),
  { type: 'finish', reason: state.finish ?? (state.pending.size > 0 ? 'tool_use' : 'stop') },
];

/** Stateless adapter for `/chat/completions` streaming endpoints. */
export class OpenAiCompatProvider implements ModelProvider {
  readonly id: string;
  readonly displayName: string;
  readonly reasoning: string | undefined;
  private readonly options: OpenAiCompatOptions;

  constructor(options: OpenAiCompatOptions) {
    this.options = options;
    this.id = `openai-compat:${options.model}`;
    this.displayName = options.model;
    this.reasoning = reasoningLabel(options);
  }

  async *stream(request: ModelRequest, signal: AbortSignal): AsyncIterable<ModelEvent> {
    const body = await this.open(request, signal);
    const state: StreamState = { pending: new Map(), finish: undefined };
    for await (const data of readSseData(body, signal)) {
      if (data.trim() === '[DONE]') break;
      yield* chunkEvents(JSON.parse(data) as Chunk, state);
    }
    yield* closingEvents(state);
  }

  private async open(request: ModelRequest, signal: AbortSignal): Promise<ReadableStream<Uint8Array>> {
    const { baseUrl, model, apiKey, headers, includeUsage } = this.options;
    const thinking = { thinking: this.options.thinking ?? null, reasoningEffort: this.options.reasoningEffort ?? null };
    const auth: Record<string, string> = apiKey === undefined ? {} : { authorization: `Bearer ${apiKey}` };
    const response = await (this.options.fetch ?? fetch)(`${baseUrl.replace(/\/+$/, '')}/chat/completions`, {
      method: 'POST',
      signal,
      headers: { 'content-type': 'application/json', ...auth, ...headers },
      body: JSON.stringify(buildBody(request, model, includeUsage, thinking)),
    });
    if (!response.ok || response.body === null) throw new Error(await errorText(response));
    return response.body;
  }
}
