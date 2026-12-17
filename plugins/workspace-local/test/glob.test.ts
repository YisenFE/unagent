import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { walkGlob } from '../src/glob.ts';

const root = mkdtempSync(join(tmpdir(), 'unagent-glob-'));

const write = (relative: string): void => {
  const path = join(root, relative);
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, '');
};

write('a.ts');
write('b.js');
write('src/c.ts');
write('src/sub/d.ts');
write('node_modules/pkg/e.ts');
write('.git/config.ts');
write('.hidden-dir/e.ts');

afterAll(() => rmSync(root, { recursive: true, force: true }));

const ignore = (relative: string): boolean =>
  relative.split(/[\\/]/).some((segment) => segment === 'node_modules' || segment === '.git');

describe('walkGlob', () => {
  it('matches recursively with ** and zero leading directories', async () => {
    const matches = (await walkGlob('**/*.ts', { cwd: root, ignore })).sort();
    expect(matches).toContain('a.ts');
    expect(matches).toContain('src/c.ts');
    expect(matches).toContain('src/sub/d.ts');
    expect(matches).not.toContain('node_modules/pkg/e.ts');
    expect(matches).not.toContain('.git/config.ts');
  });

  it('limits a single-star pattern to the root', async () => {
    const matches = await walkGlob('*.ts', { cwd: root });
    expect(matches).toContain('a.ts');
    expect(matches).not.toContain('src/c.ts');
  });

  it('supports braces, question marks and character classes', async () => {
    write('one.ts');
    write('two.ts');
    expect((await walkGlob('{one,two}.ts', { cwd: root })).sort()).toEqual(['one.ts', 'two.ts']);
    expect(await walkGlob('b?.js', { cwd: root })).toEqual([]);
    write('bx.js');
    expect(await walkGlob('b?.js', { cwd: root })).toEqual(['bx.js']);
    expect(await walkGlob('[ab].js', { cwd: root })).toEqual(['b.js']);
  });

  it('matches an explicit dotfile pattern', async () => {
    write('.hidden');
    expect(await walkGlob('.hidden', { cwd: root })).toEqual(['.hidden']);
  });
});
