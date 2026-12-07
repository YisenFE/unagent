import { parseMarkdown, serializeMarkdown } from './frontmatter.ts';
import type { SafeFs } from './safe-fs.ts';
import { newId, nowIso, slugify } from './text-utils.ts';
import { isObject, type Note } from './types.ts';

const isNote = (value: unknown): value is Note => isObject(value) && value.schemaVersion === 1
  && typeof value.id === 'string' && value.kind === 'memory-note' && typeof value.createdAt === 'string'
  && typeof value.text === 'string' && typeof value.file === 'string'
  && (value.scope === undefined || value.scope === 'user' || value.scope === 'project')
  && (value.projectKey === undefined || typeof value.projectKey === 'string');

export interface SaveNoteOptions {
  scope?: Note['scope'];
  projectKey?: string;
}

export class NoteStore {
  private readonly fs: SafeFs;

  constructor(fs: SafeFs) {
    this.fs = fs;
  }

  async save(text: string, options: SaveNoteOptions | string = {}): Promise<Note> {
    const normalized: SaveNoteOptions = typeof options === 'string'
      ? { scope: 'project', projectKey: options }
      : options;
    if (text.trim() === '') throw new Error('note text is required');
    if (normalized.scope === 'project' && !normalized.projectKey) throw new Error('project note requires projectKey');
    const id = newId('note');
    const createdAt = nowIso();
    const stamp = createdAt.replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
    // The id keeps same-second notes unique even when CJK/empty text all slugify to "note".
    const file = `${stamp}-${id}-${slugify(text)}.md`;
    const scope = normalized.scope ?? 'user';
    const projectKey = normalized.projectKey;
    const note: Note = {
      schemaVersion: 1, id, kind: 'memory-note', createdAt, text: text.trim(), file, scope,
      ...(projectKey === undefined ? {} : { projectKey }),
    };
    const meta = {
      schemaVersion: 1, id, kind: 'memory-note' as const, createdAt, scope,
      ...(projectKey === undefined ? {} : { projectKey }),
    };
    await this.fs.writeAtomic(['notes', file], serializeMarkdown(meta, note.text));
    return note;
  }

  async list(): Promise<Note[]> {
    const files = await this.fs.listFiles(['notes']);
    const notes: Note[] = [];
    for (const absolute of files) {
      const rel = absolute.replace(`${this.fs.root}/`, '').split('/');
      try {
        const doc = parseMarkdown(await this.fs.readText(rel), isObject);
        const candidate = { ...doc.meta, text: doc.body, file: rel.join('/') };
        if (isNote(candidate)) notes.push(candidate);
      } catch { /* ignore unrelated note */ }
    }
    return notes.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
}
