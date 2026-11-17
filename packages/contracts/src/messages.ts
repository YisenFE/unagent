import type { CallId, JsonValue } from './ids.ts';

export interface ToolCall {
  id: CallId;
  name: string;
  args: JsonValue;
}

export interface AssistantMessage {
  text: string;
  toolCalls: ToolCall[];
}

/** Provider-neutral model history, always derived from the session log. */
export type ChatMessage =
  | { role: 'user'; content: string }
  | { role: 'assistant'; content: string; toolCalls: ToolCall[] }
  | { role: 'tool'; callId: CallId; content: string };

export type ToolErrorCode = 'unknown_tool' | 'invalid_input' | 'denied' | 'failed' | 'timeout' | 'interrupted';

export type ToolResult =
  | { status: 'ok'; output: JsonValue; truncated?: { locator: string; totalChars: number } }
  | { status: 'error'; code: ToolErrorCode; message: string };

export type TurnOutcome =
  | { status: 'completed' }
  | { status: 'interrupted'; reason: 'user' | 'crash' }
  | { status: 'failed'; error: string };
