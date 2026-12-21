import { mkdtemp, mkdir, readFile, rm, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createLocalWorkspace } from '../src/index.ts';

const dirs: string[] = [];
const make = async () => {
  const d = await mkdtemp(join(tmpdir(), 'ua-fullfs-'));
  dirs.push(d);
  return realpath(d);
};
afterEach(async () => { await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true }))); });

describe('allow-all full filesystem (fullFs)', () => {
  it('keeps fs confined but lets fullFs read, write, list and glob outside the root', async () => {
    const root = await make();
    const outside = await make();
    await writeFile(join(outside, 'secret.txt'), 'outside');
    await mkdir(join(outside, 'sub'), { recursive: true });
    await writeFile(join(outside, 'sub', 'a.txt'), 'a');

    const workspace = await createLocalWorkspace().open(root);
    await expect(workspace.fs.readText(join(outside, 'secret.txt'))).rejects.toMatchObject({ code: 'workspace_escape' });
    await expect(workspace.fs.writeText(join(outside, 'new.txt'), 'x')).rejects.toMatchObject({ code: 'workspace_escape' });

    expect(workspace.fullFs).toBeDefined();
    await expect(workspace.fullFs?.readText(join(outside, 'secret.txt'))).resolves.toBe('outside');
    await workspace.fullFs?.writeText(join(outside, 'new.txt'), 'written');
    await expect(readFile(join(outside, 'new.txt'), 'utf8')).resolves.toBe('written');
    const entries = await workspace.fullFs?.list?.(outside);
    expect(entries?.map((entry) => entry.name)).toContain('secret.txt');
    const matches = await workspace.fullFs?.glob(join(outside, '**', '*.txt'));
    expect(matches).toEqual(expect.arrayContaining([
      join(outside, 'secret.txt'), join(outside, 'new.txt'), join(outside, 'sub', 'a.txt'),
    ]));
  });
});
