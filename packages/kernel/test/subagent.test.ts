import { HarnessError, MAX_SUBAGENT_DEPTH, type SessionId, type Workspace } from '@unagent/contracts';
import { subagentDefault } from '@unagent/plugin-subagent-default';
import { FakeModel, MemorySessionStore, callTool, echoTool, eventsOfType, hang, say, servicePlugin, testProfile } from '@unagent/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { createKernel, type Kernel } from '../src/index.ts';
import { planChild } from '../src/session/subagents.ts';

let kernel: Kernel | undefined;
afterEach(async () => {
  await kernel?.dispose();
  kernel = undefined;
});

const ROOT = '/w';

/** Paths resolve inside ROOT only, like workspace-local; nothing touches the disk. */
const fakeWorkspace = servicePlugin('workspace', {
  contract: 'workspace@1',
  open: async (cwd): Promise<Workspace> => ({
    root: cwd,
    fs: {
      resolve: async (path) => {
        const target = path === '.' ? cwd : path.startsWith('/') ? path : `${cwd}/${path}`;
        if (!target.startsWith(ROOT)) throw new HarnessError('workspace_escape', `path "${path}" resolves outside the workspace`);
        return target;
      },
      readText: async () => '',
      writeText: async () => undefined,
      glob: async () => [],
    },
    shell: { exec: async () => ({ exitCode: 0, stdout: '', stderr: '', timedOut: false }) },
  }),
});

const boot = async (model: FakeModel) => {
  const store = new MemorySessionStore();
  const { plugins } = testProfile({ model, tools: [echoTool], store });
  kernel = await createKernel({ plugins: [...plugins.filter((entry) => entry.plugin.name !== 'test-workspace'), fakeWorkspace, { plugin: subagentDefault }] });
  return { kernel, store };
};

const children = async (store: MemorySessionStore, parent: SessionId): Promise<SessionId[]> =>
  (await store.list()).filter((id) => id !== parent && store.events(id).some((event) => event.type === 'session/created' && event.parent !== undefined));

describe('subagent@1', () => {
  it('runs a delegated task as a child session and returns its answer as the tool result', async () => {
    const model = new FakeModel([callTool('agent', { task: 'count files', tools: ['echo'] }, 'c1'), say('42 files'), say('the child said 42')]);
    const { kernel: k, store } = await boot(model);
    const parent = await k.sessions.create({ cwd: ROOT });
    await parent.submit('delegate it', 'test');
    await parent.whenIdle();
    expect(eventsOfType(parent.log.events, 'tool/result')[0]?.result).toEqual({ status: 'ok', output: '42 files' });
    const [childId] = await children(store, parent.id);
    expect(childId).toBeDefined();
    const created = store.events(childId as SessionId).find((event) => event.type === 'session/created');
    expect(created).toMatchObject({ profile: 'subagent', cwd: ROOT, parent: { sessionId: parent.id, callId: 'c1' }, depth: 1, tools: ['echo'] });
    // The child saw only its own task and only the tools it was given.
    expect(model.requests[1]?.messages).toEqual([{ role: 'user', content: 'count files' }]);
    expect(model.requests[1]?.tools.map((tool) => tool.name)).toEqual(['echo']);
    expect(model.requests[0]?.tools.map((tool) => tool.name).sort()).toEqual(['agent', 'echo']);
  });

  it('refuses tools the parent cannot use and directories outside the parent', async () => {
    const model = new FakeModel([
      callTool('agent', { task: 't', tools: ['shell'] }, 'c1'),
      callTool('agent', { task: 't', cwd: '/etc' }, 'c2'),
      say('done'),
    ]);
    const { kernel: k, store } = await boot(model);
    const parent = await k.sessions.create({ cwd: ROOT });
    await parent.submit('go', 'test');
    await parent.whenIdle();
    const results = eventsOfType(parent.log.events, 'tool/result').map((event) => event.result);
    expect(results[0]).toMatchObject({ status: 'error', message: expect.stringContaining('cannot use tools its parent cannot: shell') });
    expect(results[1]).toMatchObject({ status: 'error', message: expect.stringContaining('outside the workspace') });
    expect(await children(store, parent.id)).toEqual([]);
  });

  it('caps nesting depth', async () => {
    const deep = { depth: MAX_SUBAGENT_DEPTH, toolNames: () => ['echo'], resolvePath: async (path: string) => path } as never;
    await expect(planChild(deep, { task: 't' })).rejects.toThrow(`at most ${MAX_SUBAGENT_DEPTH} levels`);
    const shallow = { depth: 0, toolNames: () => ['echo', 'agent'], resolvePath: async () => ROOT } as never;
    await expect(planChild(shallow, { task: 't' })).resolves.toEqual({ task: 't', tools: ['echo', 'agent'], cwd: ROOT, depth: 1 });
  });

  it('gives the child its parent approval override, which the child cannot loosen', async () => {
    const model = new FakeModel([callTool('agent', { task: 't' }, 'c1'), say('child'), say('parent')]);
    const { kernel: k, store } = await boot(model);
    const parent = await k.sessions.create({ cwd: ROOT });
    await parent.setApprovalPolicy({ allowTools: [], denyTools: ['echo'] }, 'user');
    await parent.submit('go', 'test');
    await parent.whenIdle();
    const [childId] = await children(store, parent.id);
    const child = k.sessions.get(childId as SessionId);
    expect(child?.approvalPolicy()).toEqual({ allowTools: [], denyTools: ['echo'] });
    await expect(child?.setApprovalPolicy(null, 'user')).rejects.toThrow(/follows its parent/);
  });

  it('interrupts the child when the parent turn is interrupted', async () => {
    const model = new FakeModel([callTool('agent', { task: 't' }, 'c1'), hang()]);
    const { kernel: k, store } = await boot(model);
    const parent = await k.sessions.create({ cwd: ROOT });
    const hanging = model.hanging();
    await parent.submit('go', 'test');
    await hanging;
    parent.interrupt();
    await parent.whenIdle();
    const [childId] = await children(store, parent.id);
    const child = k.sessions.get(childId as SessionId);
    await child?.whenIdle();
    expect(eventsOfType(child?.log.events ?? [], 'turn/completed')[0]?.outcome).toEqual({ status: 'interrupted', reason: 'user' });
    expect(eventsOfType(parent.log.events, 'turn/completed')[0]?.outcome).toEqual({ status: 'interrupted', reason: 'user' });
  });
});
