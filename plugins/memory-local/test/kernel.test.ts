import { createKernel, localPrincipal, type Kernel } from '@unagent/kernel';
import { FakeModel, testProfile } from '@unagent/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { memoryLocal } from '../src/index.ts';
import { removeDir, tempDir } from './helpers.ts';

let kernel: Kernel | undefined;
const dirs: string[] = [];

afterEach(async () => {
  await kernel?.dispose();
  kernel = undefined;
  await Promise.all(dirs.splice(0).map(removeDir));
});

describe('memoryLocal in a kernel profile', () => {
  it('loads and serves /memory status through the command bus', async () => {
    const cwd = await tempDir('memory-kernel-cwd-');
    const dataDir = await tempDir('memory-kernel-data-');
    dirs.push(cwd, dataDir);
    const model = new FakeModel();
    const profile = testProfile({ model });
    kernel = await createKernel({
      plugins: [...profile.plugins, { plugin: memoryLocal, config: { dir: dataDir } }],
    });
    const session = await kernel.sessions.create({ cwd });
    const result = await kernel.bus.runCommand(localPrincipal('memory-test'), session.id, 'memory', 'status');
    const text = result.actions.map((action) => (action.type === 'print' ? action.text : '')).join('\n');
    expect(text).toContain('Local memory status');
    expect(text).toContain(dataDir);
  });
});
