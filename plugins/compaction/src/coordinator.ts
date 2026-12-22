import type { JsonValue, SessionEvent } from '@unagent/contracts';
import { COMPACTION_EVENT, latestCompaction, type CompactionPayload } from './project.ts';

/**
 * Serializes compaction runs for one session.
 *
 * Automatic salvage runs inside a model step while a manual `/compact` can run
 * concurrently on the command bus (the command is allowed mid-turn). Both plan
 * from the latest anchor and then spend an unbounded time streaming the summary
 * before appending. Without mutual exclusion the earlier-planned run can append
 * last; because `latestCompaction` is last-event-wins, its older `throughSeq`
 * becomes the projection boundary and the newer checkpoint is discarded.
 *
 * The map is keyed by session id so different sessions still compact in parallel.
 */
export class CompactionCoordinator {
  /** Settled/queued tail per session; absent when the session has no pending run. */
  private readonly chains = new Map<string, Promise<void>>();

  /**
   * Runs `operation` after every earlier run for the same session settles
   * (FIFO). Different sessions use independent chains. The stored tail never
   * rejects (an operation failure only rejects the returned promise), so one
   * failure cannot poison later runs. The map entry is removed once its tail is
   * the newest and settled, avoiding unbounded growth in a long-lived daemon.
   */
  run<T>(sessionId: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.chains.get(sessionId) ?? Promise.resolve();
    const result = previous.then(operation, operation);
    const tail = result.then(() => undefined, () => undefined);
    this.chains.set(sessionId, tail);
    void tail.then(() => {
      if (this.chains.get(sessionId) === tail) this.chains.delete(sessionId);
    });
    return result;
  }

  /** Number of sessions with a live/queued chain (tests and diagnostics). */
  activeSessions(): number {
    return this.chains.size;
  }
}

/** Seq of the latest compaction anchor, or 0 before the first checkpoint. */
export const compactionGeneration = (events: readonly SessionEvent[]): number =>
  latestCompaction(events)?.seq ?? 0;

export type CommitResult =
  | { committed: true }
  | { committed: false; reason: 'superseded' };

/**
 * Re-checks the anchor generation immediately before the append. The caller
 * holds the per-session lock, so this only catches a compaction writer outside
 * the coordinator; the check and the (synchronously seq-assigning) append share
 * no await between them, making the generation decision atomic with the write.
 */
export const commitCompaction = async (args: {
  events: readonly SessionEvent[];
  baseGeneration: number;
  appendEvent: (name: string, payload: JsonValue) => Promise<void>;
  payload: CompactionPayload;
}): Promise<CommitResult> => {
  const currentGeneration = compactionGeneration(args.events);
  if (currentGeneration !== args.baseGeneration) {
    return { committed: false, reason: 'superseded' };
  }
  await args.appendEvent(COMPACTION_EVENT, args.payload as JsonValue);
  return { committed: true };
};
