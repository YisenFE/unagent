import { definePlugin, type ChatMessage, type ContextProvider, type InputId, type SessionEvent, type ToolResult } from '@unagent/contracts';

export const renderToolResult = (result: ToolResult): string => {
  if (result.status === 'error') return `[error:${result.code}] ${result.message}`;
  const body = typeof result.output === 'string' ? result.output : JSON.stringify(result.output);
  if (result.truncated === undefined) return body;
  return `${body}\n[output truncated: ${result.truncated.totalChars} chars total, stored as ${result.truncated.locator}]`;
};

/** Full history: every user input, assistant message (with reasoning) and tool result, in log order. No compaction. */
export const deriveMessages = (events: readonly SessionEvent[]): ChatMessage[] => {
  const inputs = new Map<InputId, string>();
  const messages: ChatMessage[] = [];
  // Calls a run_script made stay in the log but out of history; only the script's own result is model-visible.
  const scriptCalls = new Set(events.flatMap((event) => (event.type === 'tool/requested' && event.parent !== undefined ? [event.callId] : [])));
  for (const event of events) {
    if (event.type === 'tool/result' && scriptCalls.has(event.callId)) continue;
    switch (event.type) {
      case 'input/accepted':
        inputs.set(event.inputId, event.text);
        break;
      case 'turn/started':
        for (const id of event.inputIds) messages.push({ role: 'user', content: inputs.get(id) ?? '' });
        break;
      case 'model/message':
        messages.push({
          role: 'assistant',
          content: event.message.text,
          toolCalls: event.message.toolCalls,
          ...(event.message.reasoning === undefined ? {} : { reasoning: event.message.reasoning }),
          ...(event.message.raw === undefined ? {} : { raw: event.message.raw }),
        });
        break;
      case 'tool/result':
        messages.push({ role: 'tool', callId: event.callId, content: renderToolResult(event.result) });
        break;
      default:
        // Other events are not model-visible.
        break;
    }
  }
  return messages;
};

export const defaultContext: ContextProvider = { contract: 'context@1', project: deriveMessages };

export const contextDefault = definePlugin<undefined>({
  name: 'context-default',
  provides: ['context'],
  resolveConfig: () => undefined,
  apply(ctx) {
    ctx.provide('context', defaultContext);
  },
});
