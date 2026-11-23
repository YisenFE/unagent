import type { ChatMessage, FinishReason, JsonValue, ModelRequest } from '@unagent/contracts';

type WireMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: WireToolCall[]; reasoning_content?: string }
  | { role: 'tool'; tool_call_id: string; content: string };

interface WireToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

const toWire = (message: ChatMessage): WireMessage => {
  if (message.role === 'user') return { role: 'user', content: message.content };
  if (message.role === 'tool') return { role: 'tool', tool_call_id: message.callId, content: message.content };
  const toolCalls = message.toolCalls.map((call): WireToolCall => ({
    id: call.id,
    type: 'function',
    function: { name: call.name, arguments: JSON.stringify(call.args) },
  }));
  // DeepSeek requires earlier reasoning to be sent back whenever the request carries tools.
  const reasoning = message.reasoning === undefined ? {} : { reasoning_content: message.reasoning };
  return toolCalls.length === 0
    ? { role: 'assistant', content: message.content, ...reasoning }
    : { role: 'assistant', content: message.content === '' ? null : message.content, tool_calls: toolCalls, ...reasoning };
};

/** Provider-specific request fields; only sent when configured, so other endpoints never see them. */
export interface ThinkingOptions {
  thinking: 'enabled' | 'disabled' | null;
  reasoningEffort: string | null;
}

export const buildBody = (request: ModelRequest, model: string, includeUsage: boolean, options: ThinkingOptions = { thinking: null, reasoningEffort: null }): Record<string, unknown> => ({
  model,
  stream: true,
  ...(options.thinking === null ? {} : { thinking: { type: options.thinking } }),
  ...(options.reasoningEffort === null ? {} : { reasoning_effort: options.reasoningEffort }),
  ...(includeUsage ? { stream_options: { include_usage: true } } : {}),
  messages: [...(request.system === '' ? [] : [{ role: 'system', content: request.system }]), ...request.messages.map(toWire)],
  ...(request.tools.length === 0
    ? {}
    : { tools: request.tools.map((tool) => ({ type: 'function', function: { name: tool.name, description: tool.description, parameters: tool.input } })) }),
});

export const mapFinish = (reason: string | null | undefined): FinishReason | undefined => {
  switch (reason) {
    case 'stop': return 'stop';
    case 'tool_calls':
    case 'function_call': return 'tool_use';
    case 'length': return 'length';
    case 'content_filter': return 'filtered';
    default: return undefined;
  }
};

/** Tool arguments arrive as a JSON string; invalid JSON is passed through so schema validation reports it. */
export const parseArguments = (raw: string): JsonValue => {
  if (raw.trim() === '') return {};
  try {
    return JSON.parse(raw) as JsonValue;
  } catch {
    return raw;
  }
};
