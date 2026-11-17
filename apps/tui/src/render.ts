import type { EventOf, JsonValue, SessionEvent, SessionSnapshot, ToolResult, TurnOutcome } from '@unagent/contracts';

const MAX_PREVIEW = 160;

export const preview = (value: JsonValue | string, max = MAX_PREVIEW): string => {
  const text = (typeof value === 'string' ? value : JSON.stringify(value)).replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
};

const renderResult = (result: ToolResult): string =>
  result.status === 'ok' ? `    ↳ ok: ${preview(result.output)}` : `    ↳ ${result.code}: ${preview(result.message)}`;

/** Streamed text is already on screen; only end the line. */
const renderMessage = (event: EventOf<'model/message'>, streamed: boolean): string | null => {
  if (streamed) return '';
  return event.message.text === '' ? null : `${event.message.text}${event.partial ? ' [interrupted]' : ''}`;
};

const renderOutcome = (outcome: TurnOutcome): string | null => {
  if (outcome.status === 'completed') return null;
  if (outcome.status === 'failed') return `[turn failed: ${outcome.error}]`;
  return `[turn interrupted${outcome.reason === 'crash' ? ' by a daemon crash' : ''}]`;
};

/**
 * One line (or null) per event. `streamed` tells whether the assistant text
 * was already printed through deltas, so it is not printed twice.
 */
export const renderEvent = (event: SessionEvent, streamed: boolean): string | null => {
  switch (event.type) {
    case 'input/accepted':
      return `you> ${event.text}`;
    case 'model/message':
      return renderMessage(event, streamed);
    case 'model/attempt':
      return `[model error: ${event.error}]`;
    case 'tool/requested':
      return `  ⚙ ${event.name} ${preview(event.args, 120)}`;
    case 'tool/result':
      return renderResult(event.result);
    case 'approval/resolved':
      return `    approval: ${event.decision}${event.scope === 'session' ? ' (session)' : ''} by ${event.by}`;
    case 'turn/completed':
      return renderOutcome(event.outcome);
    case 'session/resumed':
      return `[session resumed; ${event.interruptedCalls.length} interrupted call(s), ${event.expiredApprovals.length} expired approval(s)]`;
    case 'log/repaired':
      return `[log repaired: dropped ${event.droppedBytes} bytes of an incomplete record]`;
    default:
      return null;
  }
};

export const approvalPrompt = (name: string, args: JsonValue): string =>
  `Approve ${name} ${preview(args, 200)}?  [y] once  [a] always this session  [n] deny: `;

/** Transcript lines for a snapshot sent instead of a long replay. */
export const renderSnapshot = (snapshot: SessionSnapshot): string[] => [
  `[resynced at seq ${snapshot.lastSeq}]`,
  ...snapshot.transcript.map((item) => {
    switch (item.kind) {
      case 'user': return `you> ${item.text}`;
      case 'assistant': return `${item.text}${item.partial ? ' [interrupted]' : ''}`;
      case 'tool': return `  ⚙ ${item.name} [${item.status}] ${item.summary}`;
      case 'turn': return `[turn ${item.outcome}: ${item.detail}]`;
    }
  }),
];
