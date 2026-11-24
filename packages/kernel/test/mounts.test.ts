import { definePlugin, isHarnessError, type AgentLoop, type MountablePlugin, type PluginEntry, type Services, type SessionId, type Workspace } from '@unagent/contracts';
import { multiagentDefault } from '@unagent/plugin-multiagent-default';
import { FakeModel, MemorySessionStore, callTool, echoTool, eventsOfType, say, testProfile, toolsPlugin } from '@unagent/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { createKernel, type Kernel } from '../src/index.ts';
import { mountedNames } from '../src/mounts/table.ts';

const kernels: Kernel[] = [];
afterEach(async () => {
  for (const kernel of kernels.splice(0)) await kernel.dispose();
});

const upper: MountablePlugin = {
  name: 'text',
  description: 'Text helpers.',
  plugin: toolsPlugin([{
    name: 'upper',
    description: 'Upper-cases text.',
    input: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
    annotations: { readOnly: true },
    execute: async (input) => ({ status: 'ok', output: String((input as { text: string }).text).toUpperCase() }),
  }], 'text-tools'),
};

/** A loop that answers every turn with a fixed text, without calling the model. */
const fixedLoop = (text: string): MountablePlugin => ({
  name: 'fixed-loop',
  plugin: {
    plugin: definePlugin({
      name: 'fixed-loop',
      description: 'Answers without the model.',
      provides: ['agentLoop'],
      resolveConfig: () => undefined,
      apply: (ctx) => ctx.provide('agentLoop', {
        contract: 'agent-loop@1',
        runTurn: async () => ({ status: 'failed', error: text }),
      } satisfies AgentLoop),
    }),
  },
});

/** Resolves every path inside the session directory, so subagents can start; nothing touches the disk. */
const pathWorkspace: Services['workspace'] = {
  contract: 'workspace@1',
  open: async (cwd): Promise<Workspace> => ({
    root: cwd,
    fs: { resolve: async () => cwd, readText: async () => '', writeText: async () => undefined, glob: async () => [] },
    shell: { exec: async () => ({ exitCode: 0, stdout: '', stderr: '', timedOut: false }) },
  }),
};

const boot = async (model: FakeModel, mountable: MountablePlugin[], options: { store?: MemorySessionStore; extra?: PluginEntry[] } = {}) => {
  const { plugins, store } = testProfile({ model, tools: [echoTool], workspace: pathWorkspace, ...(options.store === undefined ? {} : { store: options.store }) });
  const kernel = await createKernel({ plugins: [...plugins, ...(options.extra ?? [])], mountable });
  kernels.push(kernel);
  return { kernel, store: store as MemorySessionStore };
};

const results = (events: Parameters<typeof eventsOfType>[0]) => eventsOfType(events, 'tool/result').map((event) => event.result);

const codeOf = async (run: () => Promise<unknown>): Promise<string | undefined> => {
  try {
    await run();
    return undefined;
  } catch (error) {
    return isHarnessError(error) ? error.code : String(error);
  }
};

describe('runtime plugins (mount layer)', () => {
  it('offers no plugin tools when nothing is registered', async () => {
    const model = new FakeModel([say('hi')]);
    const { kernel } = await boot(model, []);
    const session = await kernel.sessions.create({ cwd: '/w' });
    await session.submit('go', 'test');
    await session.whenIdle();
    expect(model.requests[0]?.tools.map((tool) => tool.name)).toEqual(['echo']);
  });

  it('loads a tools plugin mid-turn; its tool runs through plugin_call with the real name and input', async () => {
    const model = new FakeModel([
      callTool('plugin_load', { name: 'text' }, 'c1'),
      callTool('plugin_call', { plugin: 'text', tool: 'upper', input: { text: 'abc' } }, 'c2'),
      say('done'),
    ]);
    const approvals: string[] = [];
    const { plugins } = testProfile({ model, tools: [echoTool], approver: async (request) => {
      approvals.push(`${request.toolName} ${JSON.stringify(request.args)}`);
      return { decision: 'allow', scope: 'once', by: 'test' };
    } });
    const kernel = await createKernel({ plugins, mountable: [upper] });
    kernels.push(kernel);
    const session = await kernel.sessions.create({ cwd: '/w' });
    await session.submit('go', 'test');
    await session.whenIdle();

    expect(results(session.log.events)[1]).toEqual({ status: 'ok', output: 'ABC' });
    // Approval sees the plugin's tool and its input, not the plugin_call wrapper.
    expect(approvals).toEqual(['plugin_load {"name":"text"}', 'text.upper {"text":"abc"}']);
    expect(eventsOfType(session.log.events, 'mount/loaded')).toMatchObject([{ name: 'text', slot: 'tools', by: 'model' }]);
    // The tool list (and so the prompt cache) stays the same after loading.
    expect(model.requests[2]?.tools).toEqual(model.requests[0]?.tools);
  });

  it('validates plugin_call input against the plugin tool and rejects unknown tools', async () => {
    const model = new FakeModel([
      callTool('plugin_call', { plugin: 'text', tool: 'upper', input: { text: 'x' } }, 'c1'),
      callTool('plugin_load', { name: 'text' }, 'c2'),
      callTool('plugin_call', { plugin: 'text', tool: 'lower', input: {} }, 'c3'),
      say('done'),
    ]);
    const { kernel } = await boot(model, [upper]);
    const session = await kernel.sessions.create({ cwd: '/w' });
    await session.submit('go', 'test');
    await session.whenIdle();
    const [notLoaded, , unknown] = results(session.log.events);
    expect(notLoaded).toMatchObject({ status: 'error', code: 'unknown_tool' });
    expect(unknown).toMatchObject({ status: 'error', code: 'unknown_tool' });
  });

  it('switches the agent loop only when the turn ends, and back after unload', async () => {
    const model = new FakeModel([callTool('plugin_load', { name: 'fixed-loop' }, 'c1'), say('still the default loop')]);
    const { kernel } = await boot(model, [fixedLoop('from the mounted loop')]);
    const session = await kernel.sessions.create({ cwd: '/w' });
    await session.submit('one', 'test');
    await session.whenIdle();
    expect(results(session.log.events)[0]).toMatchObject({ status: 'ok', output: { name: 'fixed-loop', slot: 'agentLoop', pending: true } });
    expect(eventsOfType(session.log.events, 'turn/completed').at(-1)?.outcome).toEqual({ status: 'completed' });

    await session.submit('two', 'test');
    await session.whenIdle();
    expect(eventsOfType(session.log.events, 'turn/completed').at(-1)?.outcome).toEqual({ status: 'failed', error: 'from the mounted loop' });
    expect(model.requests).toHaveLength(2);
  });

  it('refuses to unload a default tool or load a plugin twice', async () => {
    const model = new FakeModel([
      callTool('plugin_unload', { name: 'echo' }, 'c1'),
      callTool('plugin_load', { name: 'text' }, 'c2'),
      callTool('plugin_load', { name: 'text' }, 'c3'),
      callTool('plugin_load', { name: 'nope' }, 'c4'),
      say('done'),
    ]);
    const { kernel } = await boot(model, [upper]);
    const session = await kernel.sessions.create({ cwd: '/w' });
    await session.submit('go', 'test');
    await session.whenIdle();
    const [unloadDefault, , twice, unknown] = results(session.log.events);
    expect(unloadDefault).toMatchObject({ status: 'error', message: expect.stringContaining('only plugins loaded with plugin_load') });
    expect(twice).toMatchObject({ status: 'error', message: expect.stringContaining('already loaded') });
    expect(unknown).toMatchObject({ status: 'error', message: expect.stringContaining('no loadable plugin') });
  });

  it('rebuilds loaded plugins on resume and refuses when one is no longer registered', async () => {
    const store = new MemorySessionStore();
    const loop = fixedLoop('mounted loop after resume');
    const first = await boot(new FakeModel([callTool('plugin_load', { name: 'text' }, 'c1'), callTool('plugin_load', { name: 'fixed-loop' }, 'c2'), say('ok')]), [upper, loop], { store });
    const session = await first.kernel.sessions.create({ cwd: '/w' });
    await session.submit('go', 'test');
    await session.whenIdle();
    const id: SessionId = session.id;
    await first.kernel.dispose();
    kernels.splice(kernels.indexOf(first.kernel), 1);

    const model = new FakeModel([]);
    const second = await boot(model, [upper, loop], { store });
    const { session: resumed } = await second.kernel.sessions.resume(id);
    expect(resumed.mountedPlugins()).toEqual(['text', 'fixed-loop']);
    await resumed.submit('again', 'test');
    await resumed.whenIdle();
    expect(eventsOfType(resumed.log.events, 'turn/completed').at(-1)?.outcome).toEqual({ status: 'failed', error: 'mounted loop after resume' });
    await second.kernel.dispose();
    kernels.splice(kernels.indexOf(second.kernel), 1);

    const third = await boot(new FakeModel([]), [upper], { store });
    expect(await codeOf(() => third.kernel.sessions.resume(id))).toBe('config_invalid');
  });

  it('gives a new agent a copy of its launcher\'s plugins', async () => {
    const model = new FakeModel([
      callTool('plugin_load', { name: 'text' }, 'c1'),
      callTool('subagent', { task: 'shout', tools: ['plugin_call'] }, 'c2'),
      callTool('plugin_call', { plugin: 'text', tool: 'upper', input: { text: 'hey' } }, 'k1'),
      say('HEY'),
      say('done'),
    ]);
    const { kernel, store } = await boot(model, [upper], { extra: [{ plugin: multiagentDefault }] });
    const parent = await kernel.sessions.create({ cwd: '/w' });
    await parent.submit('go', 'test');
    await parent.whenIdle();
    const childId = (await store.list()).find((id) => id !== parent.id) as SessionId;
    const childEvents = store.events(childId);
    expect(eventsOfType(childEvents, 'mount/loaded')).toMatchObject([{ name: 'text', by: 'kernel:launcher' }]);
    expect(results(childEvents)[0]).toEqual({ status: 'ok', output: 'HEY' });
  });

  it('rejects at startup a loadable plugin that replaces another service or defines events', async () => {
    const model = new FakeModel([]);
    const store = { plugin: definePlugin({ name: 'bad', provides: ['prompt'], resolveConfig: () => undefined, apply: (ctx) => ctx.provide('prompt', { contract: 'prompt@1', build: async () => '' }) }) };
    expect(await codeOf(() => boot(model, [{ name: 'bad', plugin: store }]))).toBe('config_invalid');
    const withEvents = { plugin: definePlugin({ name: 'ev', events: [{ name: 'ev/x', schema: {}, modelVisible: false, ignorable: true }], resolveConfig: () => undefined, apply: () => undefined }) };
    expect(await codeOf(() => boot(model, [{ name: 'ev', plugin: withEvents }]))).toBe('config_invalid');
  });

  it('derives the loaded set from the log', () => {
    const at = { seq: 0, at: 0, sessionId: 's' as SessionId };
    expect(mountedNames([
      { ...at, type: 'mount/loaded', name: 'a', slot: 'tools', by: 'model' },
      { ...at, type: 'mount/loaded', name: 'l1', slot: 'agentLoop', by: 'model' },
      { ...at, type: 'mount/unloaded', name: 'l1', slot: 'agentLoop', by: 'model', reason: 'replaced by l2' },
      { ...at, type: 'mount/loaded', name: 'l2', slot: 'agentLoop', by: 'model' },
      { ...at, type: 'mount/loaded', name: 'b', slot: 'tools', by: 'model' },
      { ...at, type: 'mount/unloaded', name: 'a', slot: 'tools', by: 'model', reason: 'done' },
    ])).toEqual(['b', 'l2']);
  });
});
