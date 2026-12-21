import type { FsCapability, ToolDefinition } from '@unagent/contracts';
import { commandsCore } from '@unagent/plugin-commands-core';
import { FakeModel, callTool, say, testProfile } from '@unagent/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { createKernel, localPrincipal, type Kernel } from '../src/index.ts';

const kernels: Kernel[] = [];
afterEach(async () => { for (const kernel of kernels.splice(0)) await kernel.dispose(); });

const markerFs = (marker: string): FsCapability => ({
  resolve: async () => marker,
  readText: async () => marker,
  writeText: async () => undefined,
  glob: async () => [],
}) as FsCapability;

describe('allow-all selects the full filesystem', () => {
  it('uses the confined fs by default and fullFs after /approval allow-all', async () => {
    const seen: string[] = [];
    const probe: ToolDefinition = {
      name: 'fsProbe', description: 'reports the active fs',
      input: { type: 'object', properties: {}, required: [] },
      annotations: {},
      execute: async (_input, ctx) => {
        const marker = (ctx.fs as FsCapability & { marker?: string }).marker ?? 'unknown';
        seen.push(marker);
        return { status: 'ok', output: marker };
      },
    };
    const confined = { ...markerFs('confined'), marker: 'confined' } as FsCapability;
    const full = { ...markerFs('full'), marker: 'full' } as FsCapability;
    const model = new FakeModel([
      callTool('fsProbe', {}, 'c1'), say('ok'),
      callTool('fsProbe', {}, 'c2'), say('done'),
    ]);
    const { plugins } = testProfile({
      model, tools: [probe], approver: async () => ({ decision: 'allow' as const, scope: 'once' as const, by: 't' }),
      workspace: {
        contract: 'workspace@1',
        open: async () => ({
          root: '/w', fs: confined, fullFs: full,
          shell: { exec: async () => ({ exitCode: 0, stdout: '', stderr: '', timedOut: false }) },
        }),
      },
    });
    const kernel = await createKernel({ plugins: [...plugins, { plugin: commandsCore }] });
    kernels.push(kernel);
    const session = await kernel.sessions.create({ cwd: '/w' });
    await session.submit('go', 'test');
    await session.whenIdle();
    await kernel.bus.runCommand(localPrincipal('user'), session.id, 'approval', 'allow-all');
    await session.submit('go again', 'test');
    await session.whenIdle();
    expect(seen).toEqual(['confined', 'full']);
  });
});
