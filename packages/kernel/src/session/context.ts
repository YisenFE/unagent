import { CONTEXT_CONTRACTS, type ContextProvider, type SessionEvent } from '@unagent/contracts';
import { requireContract } from '../host/contracts.ts';
import type { Scope } from '../host/scope.ts';

/** The session's history projection, checked against the contract versions this kernel accepts. */
export const requireContext = (scope: Scope): ContextProvider =>
  requireContract('context', scope.tryGet('context'), CONTEXT_CONTRACTS, ['project'], 'add context-default to the profile');

/** Seq of the latest event the projection rewrites history from (a compaction), or 0 when there is none. */
export const historyEpoch = (scope: Scope, events: readonly SessionEvent[]): number => {
  const rewrites = requireContext(scope).projects ?? [];
  return events.findLast((event) => event.type === 'plugin/event' && rewrites.includes(event.name))?.seq ?? 0;
};

export { resolveRequestMessages } from './resolve-images.ts';
