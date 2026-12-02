import { deriveMessages, type ChatMessage, type SessionEvent } from '@unagent/contracts';
import type { CompactionAnchor } from './project.ts';

export interface CompactPlan {
  /** Last `turn/completed` seq covered by the new summary. */
  throughSeq: number;
  /** Completed turns kept verbatim after the boundary. */
  keepRecentTurns: number;
  /** Events fed to the summarizer: the previous summary (if any) plus covered events. */
  sourceMessages: ChatMessage[];
  /** Whole oldest groups dropped to fit `maxSourceChars`. */
  omittedGroups: number;
}

/**
 * Successfully completed turn boundaries after the previous anchor, oldest first.
 * Failed/interrupted turns are excluded: their tail may hold partial tool state,
 * and counting them would also shift the "keep the last N turns" arithmetic.
 */
const completedTurnSeqs = (events: readonly SessionEvent[], afterSeq: number): number[] =>
  events
    .filter(
      (event): event is Extract<SessionEvent, { type: 'turn/completed' }> =>
        event.type === 'turn/completed' && event.seq > afterSeq && event.outcome.status === 'completed',
    )
    .map((event) => event.seq);

/**
 * Splits messages into groups starting at a user message, so trimming never
 * separates an assistant toolCalls message from its tool results. Leading
 * non-user messages form the first group.
 */
export const groupMessages = (messages: readonly ChatMessage[]): ChatMessage[][] => {
  const groups: ChatMessage[][] = [];
  for (const message of messages) {
    if (message.role === 'user' || groups.length === 0) groups.push([message]);
    else groups[groups.length - 1]?.push(message);
  }
  return groups;
};

const jsonChars = (messages: readonly ChatMessage[]): number => JSON.stringify(messages).length;

/** Drops whole oldest groups until the source fits the character budget. */
const fitSource = (messages: ChatMessage[], maxSourceChars: number): { messages: ChatMessage[]; omittedGroups: number } => {
  if (maxSourceChars <= 0 || jsonChars(messages) <= maxSourceChars) return { messages, omittedGroups: 0 };
  const groups = groupMessages(messages);
  let omittedGroups = 0;
  while (groups.length > 1 && jsonChars(groups.flat()) > maxSourceChars) {
    groups.shift();
    omittedGroups += 1;
  }
  // Never drop the final group; if it alone exceeds the budget the summarizer still gets it.
  return { messages: groups.flat(), omittedGroups };
};

export interface PlanOptions {
  keepRecentTurns: number;
  maxSourceChars: number;
}

/**
 * Decides what /compact summarizes. Only completed turns are covered, so a
 * running turn's tool calls are never cut. Returns null when there are not
 * enough completed turns older than the kept tail.
 */
export const planCompaction = (
  events: readonly SessionEvent[],
  anchor: CompactionAnchor | null,
  options: PlanOptions,
): CompactPlan | null => {
  const afterSeq = anchor?.throughSeq ?? 0;
  const boundaries = completedTurnSeqs(events, afterSeq);
  const cutIndex = boundaries.length - options.keepRecentTurns;
  if (cutIndex <= 0) return null;
  const throughSeq = boundaries[cutIndex - 1];
  if (throughSeq === undefined) return null;

  // Keep every input/accepted in the view so turn/started ids still resolve to text.
  const covered = events.filter((event) => event.type === 'input/accepted' || (event.seq > afterSeq && event.seq <= throughSeq));
  const derived = deriveMessages(covered);
  const chained: ChatMessage[] = anchor === null ? derived : [summarySourceMessage(anchor.summary), ...derived];
  const fitted = fitSource(chained, options.maxSourceChars);
  return {
    throughSeq,
    keepRecentTurns: options.keepRecentTurns,
    sourceMessages: fitted.messages,
    omittedGroups: fitted.omittedGroups,
  };
};

/** Previous summary handed to the summarizer for chain compaction. */
const summarySourceMessage = (summary: string): ChatMessage => ({
  role: 'user',
  content: `<previous-summary>\n${summary}\n</previous-summary>\nMerge it with the new conversation segment into one updated summary.`,
});
