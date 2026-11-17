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

export type ModelEvent =
  | { type: 'text.delta'; text: string }
  | { type: 'tool.call'; id: string; name: string; args: JsonValue }
  | { type: 'usage'; input: number; output: number; cached?: number }
  | { type: 'finish'; reason: FinishReason };

/** Stateless translator: every request is rebuilt from the session log. */
export interface ModelProvider {
  readonly id: string;
  stream(request: ModelRequest, signal: AbortSignal): AsyncIterable<ModelEvent>;
}
