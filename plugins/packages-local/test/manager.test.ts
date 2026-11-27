import { mkdir, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PackageManager } from '../src/manager.ts';
import { fixture } from './fixture.ts';

describe('PackageManager', () => {
  it('adds a local marketplace, lists it, installs a path package read-only and reads its components', async () => {
    const { home, market } = await fixture();
    const manager = new PackageManager(home);
    await mkdir(home, { recursive: true });
    expect((await manager.addMarketplace(market, '/')).name).toBe('test-market');
    expect((await manager.catalog()).map((entry) => `${entry.id} ${entry.source.source}`)).toEqual(['notes@test-market path', 'lint@test-market url', 'npm-thing@test-market unsupported']);
    const record = await manager.install('notes@test-market');
    expect(record.dir).toMatch(/packages\/notes@[0-9a-f]{12}$/);
    expect((await stat(record.dir)).mode & 0o222).toBe(0);
    const components = await manager.components(record);
    expect(components.skills.map((skill) => `${skill.id}: ${skill.description}`)).toEqual(['notes:summarize: Summarizes notes.']);
    expect(components.commands).toMatchObject([{ id: 'notes:today', description: 'Notes for today', argumentHint: '<topic>', body: 'Write notes about $ARGUMENTS.\n' }]);
    expect(components.unsupported).toEqual(['hooks (not supported)']);
  });

  it('clones a git package at its pinned commit, refuses unsupported sources, and uninstalls', async () => {
    const { home, market, remoteSha } = await fixture();
    const manager = new PackageManager(home);
    await mkdir(home, { recursive: true });
    await manager.addMarketplace(market, '/');
    const lint = await manager.install('lint@test-market');
    expect(lint.commit).toBe(remoteSha);
    expect((await manager.components(lint)).skills.map((skill) => skill.id)).toEqual(['lint:lint-fix']);
    await expect(manager.install('npm-thing@test-market')).rejects.toThrow(/"npm" sources are not supported/);
    expect(manager.errors[0]).toMatchObject({ id: 'npm-thing@test-market' });
    await manager.uninstall('lint@test-market');
    await expect(stat(lint.dir)).rejects.toThrow();
  });

  it('adds a git marketplace by cloning it, keeps state across restarts, and removing it uninstalls its packages', async () => {
    const { home, market } = await fixture();
    await mkdir(home, { recursive: true });
    const first = new PackageManager(home);
    const record = await first.addMarketplace(`file://${market}`, '/');
    expect(record.dir).toBe(join(home, 'marketplaces', 'test-market'));
    await first.install('notes@test-market');
    await first.setEnabled('notes@test-market', false);
    const second = new PackageManager(home);
    expect((await second.packages()).map((entry) => `${entry.id} ${entry.enabled}`)).toEqual(['notes@test-market false']);
    expect(await second.enabled()).toEqual([]);
    expect(await second.removeMarketplace('test-market')).toEqual(['notes@test-market']);
    expect(await readdir(join(home, 'packages'))).toEqual([]);
  });
});
