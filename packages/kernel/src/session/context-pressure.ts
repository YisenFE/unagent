import type { ContextCompactor, SessionEvent } from '@unagent/contracts';

/**
 * Last provider-reported prompt size, i.e. the real tokenizer count of the
 * previous request. The char estimate can under-count dense code/CJK contexts
 * by ~10–15%, which would push the ratio trigger past the model's usable
 * window, so the observed count is the authoritative pressure signal. A count
 * from before the compactor's latest event measured history that is gone.
 */
export const latestObservedInput = (events: readonly SessionEvent[], compactorOwner?: string): number | undefined => {
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i];
    if (event?.type === 'plugin/event' && event.plugin === compactorOwner) return undefined;
    if (event?.type === 'model/usage' && typeof event.usage.input === 'number' && event.usage.input > 0) {
      return event.usage.input;
    }
  }
  return undefined;
};

/**
 * After a salvage, the next one waits until a request drops below this share
 * of the high-water mark. A turn that fills the window again is compacted
 * again; one that compaction could not shrink is not summarized on every step.
 */
const SALVAGE_REARM_RATIO = 0.8;

export interface ContextPressure {
  /** Best available prompt size: the estimate, or the provider's own count when that is higher. */
  pressure: number;
  overLimit: boolean;
  /** Whether to run the compactor before sending this request. */
  salvageDue: boolean;
}

/** Sizes one request against the limit and clears `state.attempted` once an earlier salvage has paid off. */
export const measurePressure = (
  env: { events: () => readonly SessionEvent[]; maxContextTokens: number },
  estimate: number,
  compactor: ContextCompactor | undefined,
  state: { attempted: boolean },
): ContextPressure => {
  // The char estimate under-counts dense contexts; never trigger later than the real last usage.
  const pressure = Math.max(estimate, latestObservedInput(env.events(), compactor?.owner) ?? 0);
  const overLimit = estimate > env.maxContextTokens;
  const ratio = compactor?.triggerRatio ?? 1;
  const highWater = ratio > 0 && ratio <= 1 ? env.maxContextTokens * ratio : env.maxContextTokens;
  if (pressure < highWater * SALVAGE_REARM_RATIO) state.attempted = false;
  return { pressure, overLimit, salvageDue: !state.attempted && compactor !== undefined && (overLimit || pressure > highWater) };
};
