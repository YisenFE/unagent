import { deriveMessages, type ChatMessage, type ContextProvider, type SessionEvent } from '@unagent/contracts';

/** Plugin name and event name; the event prefix must equal the plugin name (profile-check). */
export const COMPACTION_PLUGIN = 'compaction';
export const COMPACTION_EVENT = 'compaction/applied';

/** Payload of a logged `compaction/applied` event. A type alias (not interface) so it is assignable to JsonValue. */
export type CompactionPayload = {
  version: 1;
  /** Last event seq covered by the summary (always a `turn/completed` seq when written by /compact). */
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
 * Projects model history: the latest summary first, then full derivation of
 * every event after its coverage boundary. All `input/accepted` events stay
 * in the filtered view: queued inputs are accepted before the turn that
 * references them, and keeping the id→text map complete costs no messages
 * unless a surviving `turn/started` references them.
 */
export const projectHistory: ContextProvider['project'] = (events) => {
  const anchor = latestCompaction(events);
  if (anchor === null) return deriveMessages(events);
  const tail = events.filter((event) => event.type === 'input/accepted' || event.seq > anchor.throughSeq);
  return [summaryMessage(anchor.summary), ...deriveMessages(tail)];
};

export const compactContext: ContextProvider = {
  contract: 'context@1',
  projects: [COMPACTION_EVENT],
  project: projectHistory,
};
