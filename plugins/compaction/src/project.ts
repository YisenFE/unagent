import { deriveMessages, type ChatMessage, type ContextProvider, type SessionEvent, type TurnId } from '@unagent/contracts';

/** Plugin name and event name; the event prefix must equal the plugin name (profile-check). */
export const COMPACTION_PLUGIN = 'compaction';
export const COMPACTION_EVENT = 'compaction/applied';

/** Payload of a logged `compaction/applied` event. A type alias (not interface) so it is assignable to JsonValue. */
export type CompactionPayload = {
  version: 1;
  /** Last event seq covered by the summary: a `turn/completed` seq, or, from automatic compaction, the event before a `step/started`. */
  throughSeq: number;
  summary: string;
  keepRecentTurns: number;
  sourceMessages: number;
  /** Oldest source groups dropped before summarization because the source was over the char budget. */
  omittedGroups: number;
  model: string;
};

export const isCompactionPayload = (value: unknown): value is CompactionPayload => {
  if (typeof value !== 'object' || value === null) return false;
  const p = value as Record<string, unknown>;
  return p.version === 1
    && typeof p.throughSeq === 'number'
    && Number.isInteger(p.throughSeq)
    && p.throughSeq >= 0
    && typeof p.summary === 'string'
    && typeof p.keepRecentTurns === 'number'
    && typeof p.sourceMessages === 'number'
    && typeof p.omittedGroups === 'number'
    && typeof p.model === 'string';
};

export interface CompactionAnchor extends CompactionPayload {
  seq: number;
}

/** The latest compaction event wins: its summary already covers every earlier anchor. */
export const latestCompaction = (events: readonly SessionEvent[]): CompactionAnchor | null => {
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i];
    if (event === undefined || event.type !== 'plugin/event' || event.name !== COMPACTION_EVENT) continue;
    const payload = event.payload;
    if (isCompactionPayload(payload)) return { seq: event.seq, ...payload };
  }
  return null;
};

const SUMMARY_OPEN = '<conversation-summary>';
const SUMMARY_CLOSE = '</conversation-summary>';

/** Summaries enter history as a user message because ChatMessage has no system role. */
export const summaryMessage = (summary: string): ChatMessage => ({
  role: 'user',
  content: `${SUMMARY_OPEN}\nThe following is a compacted summary of earlier conversation, kept as context for the ongoing task:\n${summary}\n${SUMMARY_CLOSE}`,
});

/**
 * L0 microcompaction: caps one projected tool result at `maxChars`, keeping
 * head and tail. The logged result is untouched, so replay stays lossless.
 * 0/undefined disables it.
 */
export const capToolMessages = (messages: ChatMessage[], maxChars: number): ChatMessage[] => {
  if (maxChars <= 0) return messages;
  return messages.map((message) => {
    if (message.role !== 'tool') return message;
    if (typeof message.content === 'string') {
      if (message.content.length <= maxChars) return message;
      const half = Math.floor(maxChars / 2);
      const content = `${message.content.slice(0, half)}\n…[${message.content.length - maxChars} chars trimmed in projection; full output stays in the session log]…\n${message.content.slice(-half)}`;
      return { ...message, content };
    }
    // Block results: cap the text block (head/tail) and keep image blocks intact.
    const textIndex = message.content.findIndex((block) => block.type === 'text');
    const textBlock = textIndex < 0 ? undefined : message.content[textIndex];
    if (textBlock === undefined || textBlock.type !== 'text' || textBlock.text.length <= maxChars) return message;
    const half = Math.floor(maxChars / 2);
    const text = `${textBlock.text.slice(0, half)}\n…[${textBlock.text.length - maxChars} chars trimmed in projection; full output stays in the session log]…\n${textBlock.text.slice(-half)}`;
    const blocks = message.content.map((block, index) => (index === textIndex ? { type: 'text' as const, text } : block));
    return { ...message, content: blocks };
  });
};

export interface ProjectOptions {
  maxToolResultChars?: number;
}

/** The turn that was still running at `seq`, or null when the cut falls between turns. */
const turnOpenAt = (events: readonly SessionEvent[], seq: number): TurnId | null => {
  let open: TurnId | null = null;
  for (const event of events) {
    if (event.seq > seq) break;
    if (event.type === 'turn/started') open = event.turnId;
    else if (event.type === 'turn/completed') open = null;
  }
  return open;
};

/**
 * Events still projected after a cut at `throughSeq`. All `input/accepted`
 * events stay: queued inputs are accepted before the turn that references
 * them, and keeping the id→text map complete costs no messages unless a
 * surviving `turn/started` references them. A cut inside a turn also keeps
 * that turn's inputs, so the task itself is never reduced to a paraphrase.
 */
export const eventsAfter = (events: readonly SessionEvent[], throughSeq: number): SessionEvent[] => {
  const open = turnOpenAt(events, throughSeq);
  return events.filter((event) =>
    event.type === 'input/accepted'
    || event.seq > throughSeq
    || (open !== null && (event.type === 'turn/started' || event.type === 'turn/steered') && event.turnId === open));
};

/** Messages left after a cut at `throughSeq`, without the summary. */
export const projectFrom = (events: readonly SessionEvent[], throughSeq: number, maxToolResultChars: number): ChatMessage[] =>
  capToolMessages(deriveMessages(eventsAfter(events, throughSeq)), maxToolResultChars);

/** Projects model history: the latest summary first, then every event after its coverage boundary. */
export const createProjectHistory = (options: ProjectOptions = {}): ContextProvider['project'] => (events) => {
  const anchor = latestCompaction(events);
  const maxChars = options.maxToolResultChars ?? 0;
  if (anchor === null) return capToolMessages(deriveMessages(events), maxChars);
  return [summaryMessage(anchor.summary), ...projectFrom(events, anchor.throughSeq, maxChars)];
};

export const projectHistory = createProjectHistory();

export const createCompactContext = (options: ProjectOptions = {}): ContextProvider => ({
  contract: 'context@1',
  projects: [COMPACTION_EVENT],
  project: createProjectHistory(options),
});

export const compactContext = createCompactContext();
