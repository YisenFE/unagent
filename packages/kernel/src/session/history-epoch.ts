import type { SessionEvent } from '@unagent/contracts';
import type { Scope } from '../host/scope.ts';
import { requireContext } from './context.ts';

/** Seq of the latest event the projection rewrites history from (a compaction), or 0 when there is none. */
export const historyEpoch = (scope: Scope, events: readonly SessionEvent[]): number => {
  const rewrites = requireContext(scope).projects ?? [];
  return events.findLast((event) => event.type === 'plugin/event' && rewrites.includes(event.name))?.seq ?? 0;
};
