import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { EntryStore } from '../src/entry-store.ts';
import { SafeFs } from '../src/safe-fs.ts';
import { searchEntries } from '../src/search.ts';
import { removeDir, tempDir } from './helpers.ts';

const dirs: string[] = [];
const setup = async (): Promise<{ dir: string; fs: SafeFs; entries: EntryStore }> => {
  const dir = await tempDir('memory-entries-');
  dirs.push(dir);
  const fs = await SafeFs.open(dir);
  return { dir, fs, entries: new EntryStore(fs) };
};

afterEach(async () => {
  await Promise.all(dirs.splice(0).map(removeDir));
});

describe('EntryStore markdown CRUD and frontmatter', () => {
  it('creates, reads, searches, touches, archives, purges and rebuilds index', async () => {
    const { dir, entries } = await setup();
    const user = await entries.create({
      scope: 'user',
      title: 'Use pnpm workspace',
      body: 'Always run pnpm commands in this repository. TypeScript ESM imports use .ts extensions.',
      tags: ['pnpm', 'typescript'],
    });
    const project = await entries.create({
      scope: 'project',
      projectKey: 'p_aaaaaaaaaaaaaaaa',
      title: '数据库迁移流程',
      body: '修改 schema 后运行迁移并检查 postgres 索引。',
      tags: ['database'],
    });

    expect(user.id).toMatch(/^mem_/);
    const file = join(dir, 'entries', 'user', `${user.id}.md`);
    const markdown = await readFile(file, 'utf8');
    expect(markdown.startsWith('---\n{')).toBe(true);
    expect(markdown).toContain('"kind": "memory-entry"');
    expect(markdown).toContain('Always run pnpm');

    const loaded = await entries.get(user.id);
    expect(loaded.title).toBe(user.title);
    const touched = await entries.markUsed(user.id);
    expect(touched.useCount).toBe(1);
    expect(touched.lastUsedAt).toBeTruthy();

    const all = await entries.list();
    expect(all).toHaveLength(2);
    const english = searchEntries(all, { query: 'pnpm typescript', limit: 10 });
    expect(english[0]?.entry.id).toBe(user.id);
    const chinese = searchEntries(all, { query: '数据', limit: 10 });
    expect(chinese.some((hit) => hit.entry.id === project.id)).toBe(true);
    const scoped = searchEntries(all, { query: '数据库', projectKey: 'p_aaaaaaaaaaaaaaaa' });
    expect(scoped.every((hit) => hit.entry.projectKey === 'p_aaaaaaaaaaaaaaaa')).toBe(true);

    await entries.forget(user.id);
    expect((await entries.get(user.id)).status).toBe('archived');
    expect((await entries.list()).some((entry) => entry.id === user.id && entry.status === 'active')).toBe(false);
    await entries.forget(user.id, true);
    await expect(entries.get(user.id)).rejects.toThrow(/not found/);

    const index = await readFile(join(dir, 'INDEX.md'), 'utf8');
    expect(index).toContain(project.id);
    expect(index).not.toContain(user.id);

    await entries.updateStatus(project.id, 'archived');
    const removed = await entries.purgeArchivedOlderThan(1, Date.now() + 2 * 86_400_000);
    expect(removed).toContain(project.id);
  });

  it('rejects invalid ids and filesystem escape paths', async () => {
    const { fs, entries } = await setup();
    await expect(entries.get('../../etc/passwd')).rejects.toThrow(/invalid memory id/);
    await expect(fs.writeAtomic(['..', 'escape.txt'], 'x')).rejects.toThrow(/escapes root/);
  });

  it('does not follow symlinks outside the root when reading', async () => {
    const { dir, fs } = await setup();
    const outsideDir = await tempDir('memory-outside-');
    dirs.push(outsideDir);
    const outside = join(outsideDir, 'secret.md');
    await writeFile(outside, 'secret');
    await mkdir(join(dir, 'entries', 'user'), { recursive: true });
    await symlink(outside, join(dir, 'entries', 'user', 'evil.md'));
    await expect(fs.readText(['entries', 'user', 'evil.md'])).rejects.toThrow(/escapes/);
  });
});
