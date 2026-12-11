import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeModel, say, testProfile } from '@unagent/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { createKernel, type Kernel } from '@unagent/kernel';
import { memoryLocal } from '../src/index.ts';

const kernels: Kernel[] = [];
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(kernels.splice(0).map((kernel) => kernel.dispose().catch(() => undefined)));
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const boot = async (registerTools: boolean | undefined, slice: { registerTools?: boolean } | undefined) => {
  const dir = await mkdtemp(join(tmpdir(), 'unagent-memory-tools-'));
  dirs.push(dir);
  const { plugins } = testProfile({ model: new FakeModel([say('ok')]) });
  const kernel = await createKernel({
    plugins: [
      ...plugins,
      { plugin: memoryLocal, config: { dir, ...(registerTools === undefined ? {} : { registerTools }) } },
    ],
    ...(slice === undefined ? {} : { session: () => ({ pluginSettings: { 'memory-local': slice } }) }),
  });
  kernels.push(kernel);
  return kernel;
};

describe('memory register_tools per session', () => {
  it('registers tools for a session when the fresh slice enables them despite global off', async () => {
    const kernel = await boot(false, { registerTools: true });
    const session = await kernel.sessions.create({ cwd: '/w' });
    expect(session.scope.get('tools').get('memory_search')?.name).toBe('memory_search');
    expect(kernel.profile.get('tools').get('memory_search')).toBeUndefined();
  });

  it('keeps tools out of a session when the fresh slice disables them', async () => {
    const kernel = await boot(false, { registerTools: false });
    const session = await kernel.sessions.create({ cwd: '/w' });
    expect(session.scope.get('tools').get('memory_search')).toBeUndefined();
  });

  it('falls back to the boot config when no per-session slice is provided', async () => {
    const enabled = await boot(true, undefined);
    const session = await enabled.sessions.create({ cwd: '/w' });
    // Globally registered, so inherited and visible.
    expect(session.scope.get('tools').get('memory_search')?.name).toBe('memory_search');
  });
});
