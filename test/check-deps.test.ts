import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkWorkspace } from '../scripts/check-deps.ts';

const writeManifest = async (dir: string, manifest: object): Promise<void> => {
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'package.json'), JSON.stringify(manifest));
};

describe('checkWorkspace', () => {
  it('passes the real workspace', async () => {
    expect(await checkWorkspace(join(import.meta.dirname, '..'))).toEqual([]);
  });

  it('rejects a runtime dependency added to the kernel', async () => {
    const root = await mkdtemp(join(tmpdir(), 'unagent-deps-'));
    await writeManifest(join(root, 'packages/kernel'), {
      dependencies: { '@unagent/contracts': 'workspace:*', lodash: '^4.0.0' },
    });
    expect(await checkWorkspace(root)).toEqual([
      'packages/kernel: runtime dependency "lodash" is not allowed in a zero-dependency layer',
    ]);
  });

  it('rejects a plugin depending on the kernel or another plugin', async () => {
    const root = await mkdtemp(join(tmpdir(), 'unagent-deps-'));
    await writeManifest(join(root, 'plugins/bad'), {
      name: '@unagent/plugin-bad',
      dependencies: { '@unagent/kernel': 'workspace:*', '@unagent/plugin-other': 'workspace:*' },
    });
    expect(await checkWorkspace(root)).toHaveLength(2);
  });
});
