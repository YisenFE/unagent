import type { BackgroundProcess, Workspace } from '@unagent/contracts';
import { FakeModel, say, servicePlugin, testProfile } from '@unagent/testkit';
import { describe, expect, it } from 'vitest';
import { createKernel } from '../src/index.ts';

describe('background commands', () => {
  it('are killed when their session closes', async () => {
    let killed = 0;
    const workspace = servicePlugin('workspace', {
      contract: 'workspace@1',
      open: async (cwd): Promise<Workspace> => ({
        root: cwd,
        fs: { resolve: async (p) => p, readText: async () => '', writeText: async () => undefined, glob: async () => [] },
        shell: {
          exec: async () => ({ exitCode: 0, stdout: '', stderr: '', timedOut: false }),
          background: (): BackgroundProcess[] => [],
          killAll: () => {
            killed += 1;
          },
        },
      }),
    });
    const { plugins } = testProfile({ model: new FakeModel([say('hi')]) });
    const kernel = await createKernel({ plugins: [...plugins.filter((entry) => entry.plugin.name !== 'test-workspace'), workspace] });
    const session = await kernel.sessions.create({ cwd: '/w' });
    await session.close();
    expect(killed).toBe(1);
    await kernel.dispose();
  });
});
