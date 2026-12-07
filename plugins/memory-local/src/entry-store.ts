import { parseMarkdown, serializeMarkdown } from './frontmatter.ts';
import type { SafeFs } from './safe-fs.ts';
import { assertDomainId, newId, nowIso } from './text-utils.ts';
import { isObject, type EntryDraft, type EntryMeta, type MemoryEntry } from './types.ts';

export const isEntryMeta = (value: unknown): value is EntryMeta => {
  if (!isObject(value)) return false;
  return value.schemaVersion === 1
    && typeof value.id === 'string'
    && value.kind === 'memory-entry'
    && (value.scope === 'user' || value.scope === 'project')
    && typeof value.title === 'string'
    && Array.isArray(value.tags)
    && typeof value.createdAt === 'string'
    && typeof value.updatedAt === 'string';
};

const metaFrom = (entry: MemoryEntry): EntryMeta => {
  const { body, ...meta } = entry;
  void body;
  return meta;
};

export class EntryStore {
  private readonly fs: SafeFs;

  constructor(fs: SafeFs) {
    this.fs = fs;
  }

  private pathFor(meta: Pick<EntryMeta, 'id' | 'scope' | 'projectKey'>): string[] {
    assertDomainId(meta.id);
    if (meta.scope === 'user') return ['entries', 'user', `${meta.id}.md`];
    if (!meta.projectKey || !/^p_[a-f0-9]{16}$/.test(meta.projectKey)) throw new Error('project entry requires valid projectKey');
    return ['entries', 'projects', meta.projectKey, `${meta.id}.md`];
  }

  async create(draft: EntryDraft): Promise<MemoryEntry> {
    if (draft.title.trim() === '' || draft.body.trim() === '') throw new Error('memory title and body are required');
    if (draft.scope === 'project' && !draft.projectKey) throw new Error('project memory requires projectKey');
    const timestamp = nowIso();
    const id = newId('mem');
    const entry: MemoryEntry = {
      schemaVersion: 1, id, kind: 'memory-entry', scope: draft.scope,
      ...(draft.projectKey === undefined ? {} : { projectKey: draft.projectKey }),
      title: draft.title.trim(), body: draft.body.trim(),
      description: draft.description?.trim() ?? draft.body.trim().slice(0, 180),
      tags: [...new Set((draft.tags ?? []).map((tag) => tag.trim()).filter(Boolean))],
      status: 'active', confidence: Math.max(0, Math.min(1, draft.confidence ?? 0.8)),
      source: draft.source ?? { kind: 'manual' }, useCount: 0,
      createdAt: timestamp, updatedAt: timestamp,
    };
    await this.fs.writeAtomic(this.pathFor(entry), serializeMarkdown(metaFrom(entry), entry.body));
    await this.rebuildIndex();
    return entry;
  }

  async list(): Promise<MemoryEntry[]> {
    const files = await this.fs.walkFiles(['entries'], '.md');
    const entries: MemoryEntry[] = [];
    for (const file of files) {
      const relative = file.replace(`${this.fs.root}/`, '');
      try {
        const text = await this.fs.readText(relative.split('/'));
        const doc = parseMarkdown(text, isEntryMeta);
        entries.push({ ...doc.meta, body: doc.body });
      } catch { /* One corrupt/unrelated markdown must not break listing. */ }
    }
    return entries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async locate(id: string): Promise<MemoryEntry | null> {
    assertDomainId(id);
    return (await this.list()).find((entry) => entry.id === id) ?? null;
  }

  async get(id: string): Promise<MemoryEntry> {
    const entry = await this.locate(id);
    if (!entry) throw new Error(`memory not found: ${id}`);
    return entry;
  }

  private async save(entry: MemoryEntry): Promise<MemoryEntry> {
    entry.updatedAt = nowIso();
    await this.fs.writeAtomic(this.pathFor(entry), serializeMarkdown(metaFrom(entry), entry.body));
    return entry;
  }

  async markUsed(id: string): Promise<MemoryEntry> {
    const entry = await this.get(id);
    entry.useCount += 1;
    entry.lastUsedAt = nowIso();
    return this.save(entry);
  }

  async updateStatus(id: string, status: EntryMeta['status']): Promise<MemoryEntry> {
    const entry = await this.get(id);
    entry.status = status;
    return this.save(entry);
  }

  async updateContent(id: string, patch: Partial<Pick<MemoryEntry, 'title' | 'body' | 'description' | 'tags' | 'confidence'>>): Promise<MemoryEntry> {
    const entry = await this.get(id);
    if (patch.title?.trim()) entry.title = patch.title.trim();
    if (patch.body?.trim()) entry.body = patch.body.trim();
    if (patch.description !== undefined) entry.description = patch.description;
    if (patch.tags) entry.tags = [...new Set(patch.tags.map((tag) => tag.trim()).filter(Boolean))];
    if (patch.confidence !== undefined) entry.confidence = Math.max(0, Math.min(1, patch.confidence));
    return this.save(entry);
  }

  async supersede(id: string, supersedingId: string): Promise<MemoryEntry> {
    const [oldEntry, next] = await Promise.all([this.get(id), this.get(supersedingId)]);
    oldEntry.status = 'superseded';
    oldEntry.supersededBy = next.id;
    return this.save(oldEntry);
  }

  async forget(id: string, purge = false): Promise<{ id: string; purged: boolean }> {
    const entry = await this.get(id);
    if (purge) {
      await this.fs.remove(this.pathFor(entry));
      await this.rebuildIndex();
      return { id, purged: true };
    }
    await this.updateStatus(id, 'archived');
    await this.rebuildIndex();
    return { id, purged: false };
  }

  async purgeArchivedOlderThan(maxUnusedDays: number, now = Date.now(), projectKey?: string): Promise<string[]> {
    const cutoff = now - maxUnusedDays * 86_400_000;
    const removed: string[] = [];
    for (const entry of await this.list()) {
      const accessible = projectKey === undefined || entry.scope === 'user' || entry.projectKey === projectKey;
      const unusedSince = Date.parse(entry.lastUsedAt ?? entry.updatedAt);
      if (accessible && entry.status === 'archived' && Number.isFinite(unusedSince) && unusedSince < cutoff) {
        await this.fs.remove(this.pathFor(entry));
        removed.push(entry.id);
      }
    }
    if (removed.length > 0) await this.rebuildIndex();
    return removed;
  }

  async rebuildIndex(): Promise<void> {
    const entries = (await this.list()).filter((entry) => entry.status === 'active');
    const lines = ['# Memory Index', '', `Updated: ${nowIso()}`, ''];
    for (const scope of ['user', 'project'] as const) {
      lines.push(`## ${scope === 'user' ? 'User' : 'Project'}`, '');
      const scoped = entries.filter((entry) => entry.scope === scope);
      if (scoped.length === 0) lines.push('_No active entries._', '');
      for (const entry of scoped) {
        const project = entry.projectKey ? ` [${entry.projectKey}]` : '';
        lines.push(`- \`${entry.id}\`${project} ${entry.title} — ${entry.description}`);
      }
    }
    await this.fs.writeAtomic(['INDEX.md'], `${lines.join('\n')}\n`);
  }
}
