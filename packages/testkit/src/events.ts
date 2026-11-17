import type { EventOf, SessionEvent, SessionEventType } from '@unagent/contracts';

/** Event types in order; the common shape for sequence assertions. */
export const eventTypes = (events: readonly SessionEvent[]): SessionEventType[] => events.map((event) => event.type);

export const eventsOfType = <K extends SessionEventType>(events: readonly SessionEvent[], type: K): EventOf<K>[] =>
  events.filter((event): event is EventOf<K> => event.type === type);

/** Strips seq/at/sessionId so snapshots stay stable across runs. */
export const stripEnvelope = (events: readonly SessionEvent[]): object[] =>
  events.map(({ seq: _seq, at: _at, sessionId: _sessionId, ...rest }) => rest);
