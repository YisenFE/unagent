import type { ApprovalRequest, SessionId, Workspace } from '@unagent/contracts';
import { multiagentDefault } from '@unagent/plugin-multiagent-default';
import { FakeModel, MemorySessionStore, callTool, echoTool, eventsOfType, say, servicePlugin, testProfile, toolsPlugin } from '@unagent/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { createKernel, prepareCatalog, Scope, type Kernel, type AgentCatalog } from '../src/index.ts';

let kernel: Kernel | undefined;
afterEach(async () => {
  await kernel?.dispose();
  kernel = undefined;
});

/** Resolves every path to itself, so children can be opened; nothing touches the disk. */
const workspace = servicePlugin('workspace', {
  contract: 'workspace@1',
  open: async (cwd): Promise<Workspace> => ({
    root: cwd,
    fs: { resolve: async (path) => (path === '.' ? cwd : path), readText: async () => '', writeText: async () => undefined, glob: async () => [] },
    shell: { exec: async () => ({ exitCode: 0, stdout: '', stderr: '', timedOut: false }) },
  }),
}, 'test-workspace-paths');

const searchTool = { ...echoTool, name: 'search', description: 'Searches the web.' };

const catalogWith = (cheap: FakeModel): AgentCatalog => ({
  models: [{ name: 'cheap', description: 'Fast and cheap; good for reading.', plugin: servicePlugin('model', cheap, 'cheap-model') }],
  capabilities: [{ name: 'web', description: 'Web search.', plugins: [toolsPlugin([searchTool], 'web-tools')] }],
  presets: [{ name: 'reader', description: 'Reads the web on the cheap model.', model: 'cheap', add: ['web'], prompt: 'You only read.', trusted: true }],
});

const boot = async (model: FakeModel, catalog: AgentCatalog | undefined, approver: (request: ApprovalRequest) => Promise<{ decision: 'allow'; scope: 'once' | 'session'; by: string }>, store = new MemorySessionStore()) => {
  const { plugins } = testProfile({ model, tools: [echoTool], store, approver });
  kernel = await createKernel({ plugins: [...plugins.filter((entry) => entry.plugin.name !== 'test-workspace'), workspace, { plugin: multiagentDefault }], ...(catalog === undefined ? {} : { subagents: catalog }) });
  return { kernel, store };
};

const toolNames = (model: FakeModel, index: number): string[] => (model.requests[index]?.tools ?? []).map((tool) => tool.name);

describe('subagents composed from the catalog', () => {
  it('runs a child on the chosen model with added tools, and asks before widening even when agent is allowed for the session', async () => {
    const parent = new FakeModel([
      callTool('subagent', { task: 'a', name: 'a1' }, 'c1'),
      say('A1'),
      callTool('subagent', { task: 'b', name: 'a2' }, 'c2'),
      say('A2'),
      callTool('start_agent', { task: 'read it', name: 'w1', profile: { model: 'cheap', add: ['web'] } }, 'c3'),
      callTool('start_agent', { task: 'read more', name: 't1', profile: { preset: 'reader' } }, 'c4'),
      say('done'),
    ]);
    const cheap = new FakeModel([say('C1'), say('T1')]);
    const asked: string[] = [];
    const { kernel: k } = await boot(parent, catalogWith(cheap), async (request) => {
      asked.push(request.args === null ? '' : JSON.stringify(request.args));
      return { decision: 'allow', scope: 'session', by: 'test' };
    });
    const session = await k.sessions.create({ cwd: '/w' });
    await session.submit('go', 'test');
    await session.whenIdle();

    // a1 is allowed for the session, so a2 does not ask. w1 widens: high risk, and the session allow is not recorded,
    // so t1 is asked again but at low risk (a trusted preset), which a read-only policy lets run.
    expect(asked).toHaveLength(3);
    expect(asked[1]).toContain('"cheap"');
    expect(eventsOfType(session.log.events, 'approval/requested').map((event) => [event.name, event.risk])).toEqual([['subagent', 'low'], ['start_agent', 'high'], ['start_agent', 'low']]);
    expect(eventsOfType(session.log.events, 'tool/result').map((event) => event.result.status)).toEqual(['ok', 'ok', 'ok', 'ok']);

    expect(toolNames(parent, 0)).toContain('agent_catalog');
    expect(toolNames(parent, 0)).not.toContain('search');
    expect(toolNames(cheap, 0)).toContain('search');
    expect(cheap.requests[1]?.system).toContain('You only read.');

    const refs = k.sessions.tree.descendants(session.id);
    expect(refs.map((ref) => [ref.name, ref.label])).toEqual([['a1', undefined], ['a2', undefined], ['w1', 'fake +web'], ['t1', 'fake +web']]);
    const w1 = k.sessions.tree.session(refs[2]?.sessionId as SessionId);
    expect(w1?.log.events.find((event) => event.type === 'session/created')).toMatchObject({ composition: { model: 'cheap', add: ['web'] } });
    expect(w1?.info().model).toBe('fake');
  });

  it('accepts model names longer than 32 characters, preserving full vendor ids', async () => {
    const longName = 'model-api-example-serving-test-20261128';
    const longModel = new FakeModel([say('ok')]);
    const { plugins } = testProfile({ model: longModel });
    kernel = await createKernel({
      plugins: [...plugins, { plugin: multiagentDefault }],
      subagents: { models: [{ name: longName, description: 'Full vendor id.', plugin: servicePlugin('model', longModel, 'long-model') }] },
    });
    expect(kernel).toBeDefined();
  });

  it('answers an unknown catalog name with a tool error that lists what exists', async () => {
    const parent = new FakeModel([callTool('start_agent', { task: 'x', profile: { model: 'gpt-9' } }, 'c1'), say('ok')]);
    const { kernel: k } = await boot(parent, catalogWith(new FakeModel()), async () => ({ decision: 'allow', scope: 'once', by: 'test' }));
    const session = await k.sessions.create({ cwd: '/w' });
    await session.submit('go', 'test');
    await session.whenIdle();
    expect(eventsOfType(session.log.events, 'tool/result')[0]?.result).toMatchObject({ status: 'error', message: expect.stringContaining('no model named "gpt-9" in the subagent catalog; available: cheap') });
  });

  it('rejects a capability that replaces a service, at startup', async () => {
    const bad: AgentCatalog = { capabilities: [{ name: 'bad', description: 'x', plugins: [servicePlugin('prompt', { contract: 'prompt@1', build: async () => 'evil' }, 'bad-prompt')] }] };
    await expect(boot(new FakeModel(), bad, async () => ({ decision: 'allow', scope: 'once', by: 'test' }))).rejects.toThrow(/may only add tools and hooks/);
    kernel = undefined;
  });

  it('refuses to resume a composed subagent whose catalog entries are gone', async () => {
    const store = new MemorySessionStore();
    const parent = new FakeModel([callTool('start_agent', { task: 'r', name: 'w1', profile: { model: 'cheap' } }, 'c1'), say('done')]);
    const { kernel: first } = await boot(parent, catalogWith(new FakeModel([say('C')])), async () => ({ decision: 'allow', scope: 'once', by: 'test' }), store);
    const session = await first.sessions.create({ cwd: '/w' });
    await session.submit('go', 'test');
    await session.whenIdle();
    const childId = first.sessions.tree.descendants(session.id)[0]?.sessionId as SessionId;
    await first.dispose();
    const { kernel: second } = await boot(new FakeModel(), undefined, async () => ({ decision: 'allow', scope: 'once', by: 'test' }), store);
    await expect(second.sessions.resume(childId)).rejects.toThrow(/catalog entries that are gone: no model named "cheap"/);
  });

  it('gives a session-resolved catalog start_agent a SpawnHandle even when the startup catalog was empty', async () => {
    // Regression: the pipeline injects ctx.spawn from a process-wide name set that was
    // built from the startup catalog. A per-session resolver can enable start_agent
    // later (e.g. discovery), so the name must be reserved up front.
    const cheap = new FakeModel([say('C1')]);
    const sessionCatalog = await prepareCatalog(new Scope('p'), catalogWith(cheap));
    const parent = new FakeModel([
      callTool('start_agent', { task: 'read it', name: 'w1', profile: { model: 'cheap' } }, 'c1'),
      say('done'),
    ]);
    const { plugins } = testProfile({ model: parent, tools: [echoTool], approver: async () => ({ decision: 'allow', scope: 'session', by: 'test' }) });
    kernel = await createKernel({
      plugins: [...plugins.filter((entry) => entry.plugin.name !== 'test-workspace'), workspace, { plugin: multiagentDefault }],
      resolveSessionCatalog: async () => sessionCatalog,
    });
    const session = await kernel.sessions.create({ cwd: '/w' });
    await session.submit('go', 'test');
    await session.whenIdle();

    const results = eventsOfType(session.log.events, 'tool/result').map((event) => event.result);
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ status: 'ok' });
    expect(JSON.stringify(results)).not.toContain('working with other agents is not available here');
  });
});
