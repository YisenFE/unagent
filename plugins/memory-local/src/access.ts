import type { EntryStore } from './entry-store.ts';
import type { MemoryEntry } from './types.ts';

export type MemoryAccessCode = 'not_found' | 'denied';

export class MemoryAccessError extends Error {
  readonly code: MemoryAccessCode;

  constructor(code: MemoryAccessCode, message: string) {
    super(message);
    this.name = 'MemoryAccessError';
    this.code = code;
  }
}

/** User entries are global; project entries are visible only under their canonical project key. */
export const entryBelongsToProject = (entry: MemoryEntry, projectKey: string): boolean =>
  entry.scope === 'user' || (entry.scope === 'project' && entry.projectKey === projectKey);

export const assertEntryAccess = (entry: MemoryEntry, projectKey: string): MemoryEntry => {
  if (entryBelongsToProject(entry, projectKey)) return entry;
  // Do not reveal whether another project's id exists.
  throw new MemoryAccessError('not_found', `memory not found: ${entry.id}`);
};

export const getAccessibleEntry = async (
  entries: EntryStore,
  id: string,
  projectKey: string,
): Promise<MemoryEntry> => assertEntryAccess(await entries.get(id), projectKey);
