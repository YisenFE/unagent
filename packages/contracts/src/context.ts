import type { SessionEvent } from './events.ts';
import type { ChatMessage } from './messages.ts';

/** Contract versions this kernel accepts, newest first. */
export const CONTEXT_CONTRACTS = ['context@1'] as const;
export type ContextContract = (typeof CONTEXT_CONTRACTS)[number];

/**
 * Turns logged events into model history. Compaction belongs here.
 * `project` must be a pure function of the events: replaying a log gives the
 * same history, and nothing outside the log reaches the model.
 */
export interface ContextProvider {
  readonly contract: ContextContract;
  project(events: readonly SessionEvent[]): ChatMessage[];
}
