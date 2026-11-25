import type { JsonSchema, JsonValue } from './ids.ts';
import type { ChatMessage } from './messages.ts';

export interface ToolSpec {
  name: string;
  description: string;
  input: JsonSchema;
}

export interface ModelRequest {
  system: string;
  messages: ChatMessage[];
  tools: ToolSpec[];
}

export type FinishReason = 'stop' | 'tool_use' | 'length' | 'filtered';

export interface TokenUsage {
  /** Prompt tokens, including cached ones. */
  input: number;
  output: number;
  /** Prompt tokens served from the provider's cache; absent when the provider does not report it. */
  cached?: number;
  /** Output tokens spent on reasoning; absent when not reported. */
  reasoning?: number;
}

export type ModelEvent =
  | { type: 'text.delta'; text: string }
  | { type: 'reasoning.delta'; text: string }
  | { type: 'tool.call'; id: string; name: string; args: JsonValue }
  /** The provider's own record of the whole message; sent at most once, before `finish`. */
  | { type: 'message.raw'; provider: string; content: JsonValue }
  | ({ type: 'usage' } & TokenUsage)
  | { type: 'finish'; reason: FinishReason };

/** Stateless translator: every request is rebuilt from the session log. */
export interface ModelProvider {
  readonly id: string;
  /** Short name for status displays, e.g. the model name; falls back to `id`. */
  readonly displayName?: string;
  /** Thinking setting for status displays, e.g. "high", "off"; absent when the provider default applies. */
  readonly reasoning?: string;
  stream(request: ModelRequest, signal: AbortSignal): AsyncIterable<ModelEvent>;
}
