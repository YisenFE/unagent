import type { SessionEvent } from './events.ts';
import type { LogHeader, SessionSummary } from './store.ts';

/** Previews are flattened and capped so picker rows stay one/two lines. */
export const SESSION_PREVIEW_MAX = 160;

const flatten = (text: string): string => text.replace(/\s+/g, ' ').trim().slice(0, SESSION_PREVIEW_MAX);

/**
 * Projects a loaded log onto the small record the resume list needs. The cwd
 * comes from `session/created`; the summary is the first accepted user input.
 */
export const summarizeEvents = (header: LogHeader, events: readonly SessionEvent[], updatedAt?: number): SessionSummary => {
  const created = events.find((event) => event.type === 'session/created');
  const firstInput = events.find((event) => event.type === 'input/accepted');
  const text = firstInput?.type === 'input/accepted' ? firstInput.text : undefined;
  const preview = typeof text === 'string' && text.trim() !== '' ? flatten(text) : undefined;
  const cwd = created?.type === 'session/created' && typeof created.cwd === 'string' ? created.cwd : undefined;
  return {
    id: header.sessionId,
    ...(cwd !== undefined ? { cwd } : {}),
    ...(preview !== undefined && preview !== '' ? { preview } : {}),
    createdAt: header.createdAt,
    updatedAt: updatedAt ?? header.createdAt,
  };
};
