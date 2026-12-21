import type { FsCapability, ShellResult, ToolDefinition } from '@unagent/contracts';
import { commandsCore } from '@unagent/plugin-commands-core';
import { FakeModel, callTool, say, testProfile } from '@unagent/testkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createKernel, localPrincipal, type Kernel } from '../src/index.ts';

const kernels: Kernel[] = [];
afterEach(async () => { for (const kernel of kernels.splice(0)) await kernel.dispose(); });

const markerFs = (marker: string): FsCapability => ({
  marker,
  resolve: async () => marker, readText: async () => marker, writeText: async () => undefined, glob: async () => [],
}) as FsCapability & { marker: string };

describe('approval mode vs isolation axes', () => {
  it('defaults to confined/on, allow-all opens both, and sandbox/fs overrides decouple them', async () => {
    const fsSeen: string[] = [];
    const sandboxSeen: string[] = [];
    const exec = vi.fn(async (_command: string, options?: { sandbox?: 'on' | 'off' }): Promise<ShellResult> => {
      sandboxSeen.push(options?.sandbox ?? 'missing');
      return { exitCode: 0, stdout: '', stderr: '', timedOut: false };
    });
    const probe: ToolDefinition = {
      name: 'shell', description: 'probe shell isolation',
      input: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'], additionalProperties: false },
      annotations: { destructive: true },
      execute: async (input, ctx) => {
        fsSeen.push((ctx.fs as FsCapability & { marker?: string }).marker ?? 'unknown');
        await ctx.shell.exec(String((input as { command: string }).command), { timeoutMs: 1000, signal: ctx.signal });
        return { status: 'ok', output: 'ok' };
      },
    };
    const model = new FakeModel([
      callTool('shell', { command: 'echo one' }, 'c1'), say('ok'),
      callTool('shell', { command: 'echo two' }, 'c2'), say('ok'),
      callTool('shell', { command: 'echo three' }, 'c3'), say('ok'),
      callTool('shell', { command: 'echo four' }, 'c4'), say('done'),
    ]);
    const { plugins } = testProfile({
      model, tools: [probe],
      workspace: {
        contract: 'workspace@1',
        open: async () => ({
          root: '/w', fs: markerFs('confined'), fullFs: markerFs('full'),
          shell: { exec },
        }),
      },
    });
    const kernel = await createKernel({ plugins: [...plugins, { plugin: commandsCore }] });
    kernels.push(kernel);
    const session = await kernel.sessions.create({ cwd: '/w' });
    const run = async () => { await session.submit('go', 'test'); await session.whenIdle(); };
    const approval = async (args: string) =>
      kernel.bus.runCommand(localPrincipal('user'), session.id, 'approval', args);

    await run();
    await approval('allow-all');
    await run();
    await approval('sandbox on');
    await run();
    await approval('fs workspace');
    await run();

    expect(fsSeen).toEqual(['confined', 'full', 'full', 'confined']);
    expect(sandboxSeen).toEqual(['on', 'off', 'on', 'on']);
    expect(exec).toHaveBeenCalledTimes(4);
  });
});
