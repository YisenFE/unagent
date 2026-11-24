import { existsSync } from 'node:fs';
import { chmod, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ApprovalRequest, PluginEntry, SessionId } from '@unagent/contracts';
import { createNodeRunner } from '@unagent/plugin-plugin-runner-node';
import { LocalPluginStore } from '@unagent/plugin-plugin-store-local';
import { FakeModel, MemorySessionStore, callTool, eventsOfType, say, servicePlugin, testProfile } from '@unagent/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { createKernel, type Kernel } from '../src/index.ts';
import { MAX_DYNAMIC_LOOP_STEPS } from '../src/mounts/stored.ts';

const sandboxed = process.platform === 'darwin' && existsSync('/usr/bin/sandbox-exec');
const kernels: Kernel[] = [];
afterEach(async () => {
  for (const kernel of kernels.splice(0)) await kernel.dispose();
});

const TOOL_SOURCE = `export default { tools: [{
  name: 'count', description: 'Counts words.', input: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] }, readOnly: true,
  execute: async ({ text }) => text.split(/\\s+/).filter(Boolean).length,
}] };`;
const TOOL = { name: 'word-count', kind: 'tool', description: 'Counts words.', whenToUse: 'Word counts.', source: TOOL_SOURCE } as const;

/** Calls the model forever; only the kernel's step limit ends its turn. */
const RUNAWAY_LOOP = `export default { async runTurn(turn) {
  for (;;) {
    const result = await turn.callModel();
    if (result.kind !== 'message') return { status: 'failed', error: result.kind === 'failed' ? result.error : 'interrupted' };
  }
} };`;

const boot = async (model: FakeModel, options: { dir?: string; sessions?: MemorySessionStore; deny?: (request: ApprovalRequest) => boolean } = {}) => {
  const dir = options.dir ?? await mkdtemp(join(tmpdir(), 'unagent-saved-'));
  const asked: ApprovalRequest[] = [];
  const { plugins, store } = testProfile({ model, ...(options.sessions === undefined ? {} : { store: options.sessions }), approver: async (request) => {
    asked.push(request);
    return { decision: options.deny?.(request) === true ? 'deny' : 'allow', scope: 'once', by: 'test' };
  } });
  const extra: PluginEntry[] = [
    servicePlugin('pluginStore', new LocalPluginStore(dir)),
    servicePlugin('pluginRunner', createNodeRunner({ memoryMb: 64, startTimeoutMs: 5_000, callTimeoutMs: 5_000 })),
  ];
  const kernel = await createKernel({ plugins: [...plugins, ...extra] });
  kernels.push(kernel);
  return { kernel, dir, asked, sessions: store as MemorySessionStore };
};

const run = async (kernel: Kernel, text = 'go') => {
  const session = await kernel.sessions.create({ cwd: '/w' });
  await session.submit(text, 'test');
  await session.whenIdle();
  return session;
};

const results = (events: Parameters<typeof eventsOfType>[0]) => eventsOfType(events, 'tool/result').map((event) => event.result);

describe.skipIf(!sandboxed)('saved (model-written) plugins', () => {
  it('saves, loads after approving the exact source, and runs its tool in the sandboxed process', async () => {
    const model = new FakeModel([
      callTool('plugin_save', TOOL, 'c1'),
      callTool('plugin_load', { name: 'word-count' }, 'c2'),
      callTool('plugin_call', { plugin: 'word-count', tool: 'count', input: { text: 'one two three' } }, 'c3'),
      say('3 words'),
    ]);
    const { kernel, asked } = await boot(model);
    const session = await run(kernel);
    expect(results(session.log.events)[2]).toEqual({ status: 'ok', output: 3 });
    const load = asked.find((request) => request.toolName === 'plugin_load');
    expect(load).toMatchObject({ risk: 'high', args: { name: 'word-count', version: 1, kind: 'tool', source: TOOL_SOURCE } });
    expect(eventsOfType(session.log.events, 'mount/loaded')).toMatchObject([{ name: 'word-count', slot: 'tools', version: 1, sha256: expect.stringMatching(/^[0-9a-f]{64}$/) }]);
  });

  it('loads nothing when the user denies it', async () => {
    const model = new FakeModel([callTool('plugin_save', TOOL, 'c1'), callTool('plugin_load', { name: 'word-count' }, 'c2'), say('ok')]);
    const { kernel } = await boot(model, { deny: (request) => request.toolName === 'plugin_load' });
    const session = await run(kernel);
    expect(results(session.log.events)[1]).toMatchObject({ status: 'error', code: 'denied' });
    expect(eventsOfType(session.log.events, 'mount/loaded')).toEqual([]);
  });

  it('stops a model-written loop at the kernel step limit', async () => {
    const replies = Array.from({ length: MAX_DYNAMIC_LOOP_STEPS + 5 }, () => say('again'));
    const model = new FakeModel([
      callTool('plugin_save', { name: 'runaway', kind: 'loop', description: 'Never stops.', whenToUse: 'Never.', source: RUNAWAY_LOOP }, 'c1'),
      callTool('plugin_load', { name: 'runaway' }, 'c2'),
      say('loaded'),
      ...replies,
    ]);
    const { kernel } = await boot(model);
    const session = await run(kernel);
    const before = model.requests.length;
    await session.submit('run it', 'test');
    await session.whenIdle();
    expect(model.requests.length - before).toBe(MAX_DYNAMIC_LOOP_STEPS);
    expect(eventsOfType(session.log.events, 'turn/completed').at(-1)?.outcome).toMatchObject({ status: 'failed', error: expect.stringContaining('kernel limit') });
  });

  it('resumes with the approved version and refuses it once its file was changed', async () => {
    const sessions = new MemorySessionStore();
    const model = new FakeModel([callTool('plugin_save', TOOL, 'c1'), callTool('plugin_load', { name: 'word-count' }, 'c2'), say('ok')]);
    const first = await boot(model, { sessions });
    const session = await run(first.kernel);
    const id: SessionId = session.id;
    await first.kernel.dispose();
    kernels.splice(kernels.indexOf(first.kernel), 1);

    const second = await boot(new FakeModel([]), { dir: first.dir, sessions });
    const { session: resumed } = await second.kernel.sessions.resume(id);
    expect(resumed.mountedPlugins()).toEqual(['word-count']);
    await second.kernel.dispose();
    kernels.splice(kernels.indexOf(second.kernel), 1);

    const versionDir = join(first.dir, 'word-count', '1');
    await chmod(versionDir, 0o755);
    await chmod(join(versionDir, 'index.mjs'), 0o644);
    await writeFile(join(versionDir, 'index.mjs'), `${TOOL_SOURCE}\n// changed\n`);
    const third = await boot(new FakeModel([]), { dir: first.dir, sessions });
    await expect(third.kernel.sessions.resume(id)).rejects.toThrow(/sha256 mismatch/);
  });
});
