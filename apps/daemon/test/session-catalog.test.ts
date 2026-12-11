import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Scope } from '@unagent/kernel';
import { afterEach, describe, expect, it } from 'vitest';
import { createSessionCatalogResolver } from '../src/session-catalog.ts';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const MODEL = '[model]\nbase_url = "https://example.test"\nmodel = "m"\napi_key = "sk-test"\n';

const write = (dir: string, body: string) => writeFile(join(dir, 'settings.toml'), body, 'utf8');

describe('createSessionCatalogResolver', () => {
  it('builds a catalog from fresh presets and caches by fingerprint', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'unagent-catalog-'));
    dirs.push(dir);
    const file = join(dir, 'settings.toml');
    await write(
      dir,
      `${MODEL}
[presets.reviewer]
description = "Reviews changes"
prompt = "Be concise."
`,
    );

    const resolve = createSessionCatalogResolver(file);
    const scope = new Scope('root').fork('s1');

    const first = await resolve({ scope });
    expect(first?.view.presets.map((p) => p.name)).toEqual(['reviewer']);

    // Same file -> cached instance.
    const second = await resolve({ scope });
    expect(second).toBe(first);

    // New preset -> rebuilt with the fresh entry.
    await write(
      dir,
      `${MODEL}
[presets.reviewer]
description = "Reviews changes"

[presets.implementer]
description = "Implements"
`,
    );
    const third = await resolve({ scope });
    expect(third).not.toBe(first);
    expect(third?.view.presets.map((p) => p.name).sort()).toEqual(['implementer', 'reviewer']);
  });

  it('returns undefined when no catalog extras exist', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'unagent-catalog-'));
    dirs.push(dir);
    const file = join(dir, 'settings.toml');
    await write(dir, MODEL);
    const resolve = createSessionCatalogResolver(file);
    const catalog = await resolve({ scope: new Scope('root').fork('s') });
    expect(catalog).toBeUndefined();
  });

  it('fails closed on an invalid preset reference', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'unagent-catalog-'));
    dirs.push(dir);
    const file = join(dir, 'settings.toml');
    await write(
      dir,
      `${MODEL}
[presets.broken]
description = "bad"
model = "does-not-exist"
`,
    );
    const resolve = createSessionCatalogResolver(file);
    await expect(resolve({ scope: new Scope('root').fork('s') })).rejects.toThrow();
  });
});
