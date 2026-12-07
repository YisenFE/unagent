import type { CallId, JsonValue } from './ids.ts';

export interface ToolCall {
  id: CallId;
  name: string;
  args: JsonValue;
}

/**
 * A provider's own record of an assistant message, e.g. Claude content blocks
 * with signed thinking. Logged with the message and sent back unchanged to the
 * same provider; other providers ignore it.
 */
export interface ProviderBlocks {
  provider: string;
  content: JsonValue;
}

export interface AssistantMessage {
  text: string;
  toolCalls: ToolCall[];
  /**
   * Thinking text the provider streamed separately (DeepSeek `reasoning_content`).
   * Logged and sent back on later requests, because some providers reject a
   * tool-calling conversation whose earlier reasoning is missing.
   */
  reasoning?: string;
  raw?: ProviderBlocks;
}

/**
 * User-facing narration for a message. Visible assistant text always wins;
 * tool-call-only messages commonly leave `text` empty and put the model's
 * short explanation in `reasoning`, which clients use as the fallback line.
 */
export const assistantNarration = (message: Pick<AssistantMessage, 'text' | 'reasoning'>): string =>
  message.text.trim() === '' ? (message.reasoning ?? '') : message.text;

/** Provider-neutral model history, always derived from the session log. */
export type ChatMessage =
  | { role: 'user'; content: string }
  | { role: 'assistant'; content: string; toolCalls: ToolCall[]; reasoning?: string; raw?: ProviderBlocks }
  | { role: 'tool'; callId: CallId; content: string };

export type ToolErrorCode = 'unknown_tool' | 'invalid_input' | 'denied' | 'failed' | 'timeout' | 'interrupted';

export type ToolResult =
  | { status: 'ok'; output: JsonValue; truncated?: { locator: string; totalChars: number } }
  | { status: 'error'; code: ToolErrorCode; message: string };

export type TurnOutcome =
  | { status: 'completed' }
  | { status: 'interrupted'; reason: 'user' | 'crash' }
  | { status: 'failed'; error: string };
