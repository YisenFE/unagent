import { chmod, mkdir, mkdtemp, readdir, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isHarnessError, type PluginSourceSpec } from '@unagent/contracts';
import { describe, expect, it } from 'vitest';
import { LocalPluginStore, checkSource } from '../src/index.ts';

const by = { sessionId: 's1', agent: 'main' };
const SOURCE = "import { hostname } from 'node:os';\nexport default { tools: [] };\n";
const spec = (overrides: Partial<PluginSourceSpec> = {}): PluginSourceSpec => ({
  name: 'word-count', kind: 'tool', description: 'Counts words.', whenToUse: 'When asked how long a text is.', source: SOURCE, ...overrides,
});

const fresh = async (): Promise<{ store: LocalPluginStore; dir: string }> => {
  const dir = await mkdtemp(join(tmpdir(), 'unagent-plugins-'));
  return { store: new LocalPluginStore(dir, () => new Date('2026-11-24T00:00:00Z')), dir };
};

const reason = async (run: () => Promise<unknown>): Promise<string> => {
  try {
    await run();
    return 'no error';
  } catch (error) {
    return isHarnessError(error) ? `${error.code}: ${error.message}` : String(error);
  }
};

describe('LocalPluginStore', () => {
  it('saves numbered, read-only versions with their hash and lists the latest', async () => {
    const { store, dir } = await fresh();
    const first = await store.save(spec(), by);
    const second = await store.save(spec({ source: `${SOURCE}// v2\n` }), by);
    expect([first.version, second.version]).toEqual([1, 2]);
    expect(first.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(await store.list()).toEqual([second]);
    expect((await store.list({ all: true })).map((info) => info.version)).toEqual([1, 2]);
    expect(await store.get('word-count', 1)).toEqual(first);
    expect(await store.read(first)).toBe(SOURCE);
    expect((await stat(join(dir, 'word-count', '1', 'index.mjs'))).mode & 0o222).toBe(0);
  });

  it('refuses a source that changed after it was saved', async () => {
    const { store, dir } = await fresh();
    const info = await store.save(spec(), by);
    const versionDir = join(dir, 'word-count', '1');
    await chmod(versionDir, 0o755);
    await chmod(join(versionDir, 'index.mjs'), 0o644);
    await writeFile(join(versionDir, 'index.mjs'), `${SOURCE}// tampered\n`);
    expect(await reason(() => store.read(info))).toMatch(/^log_corrupt: .*sha256 mismatch/);
  });

  it('ignores a version whose save did not finish and never reuses its number', async () => {
    const { store, dir } = await fresh();
    await mkdir(join(dir, 'word-count', '1'), { recursive: true });
    expect(await store.list()).toEqual([]);
    expect((await store.save(spec(), by)).version).toBe(2);
    expect(await readdir(join(dir, 'word-count'))).toEqual(['1', '2']);
  });

  it('gives parallel saves distinct versions', async () => {
    const { store } = await fresh();
    const saved = await Promise.all([1, 2, 3].map((n) => store.save(spec({ source: `${SOURCE}// ${n}\n` }), by)));
    expect(saved.map((info) => info.version).sort()).toEqual([1, 2, 3]);
  });

  it('checks the name, kind and texts', async () => {
    const { store } = await fresh();
    expect(await reason(() => store.save(spec({ name: '../escape' }), by))).toMatch(/name must be/);
    expect(await reason(() => store.save(spec({ kind: 'service' as 'tool' }), by))).toMatch(/kind must be/);
    expect(await reason(() => store.save(spec({ whenToUse: ' ' }), by))).toMatch(/whenToUse/);
    expect(await store.get('../escape')).toBeUndefined();
  });
});

describe('checkSource', () => {
  it.each([
    ["import x from 'lodash'; export default x;", /imports "lodash"/],
    ["export { a } from './a.mjs'; export default 1;", /imports ".\/a.mjs"/],
    ["import './side.mjs'; export default 1;", /imports ".\/side.mjs"/],
    ["export default async () => import('node:fs');", /dynamic import/],
    ["const fs = require('fs'); export default fs;", /require/],
    ['const a = 1;', /default export/],
    ['', /empty/],
  ])('refuses %j', (source, message) => {
    expect(() => checkSource(source)).toThrow(message);
  });

  it('accepts node: built-ins', () => {
    expect(() => checkSource("import { join } from 'node:path';\nimport * as os from 'node:os';\nexport default { join, os };")).not.toThrow();
  });
});
