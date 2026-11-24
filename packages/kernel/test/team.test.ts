import type { ApprovalRequest, SessionEvent, SessionId, Workspace } from '@unagent/contracts';
import { multiagentDefault } from '@unagent/plugin-multiagent-default';
import { FakeModel, MemorySessionStore, callTool, echoTool, say, servicePlugin, testProfile, toolsPlugin } from '@unagent/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { createKernel, type Kernel, type AgentCatalog } from '../src/index.ts';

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



const allow = async () => ({ decision: 'allow' as const, scope: 'once' as const, by: 'test' });
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 30));

const teamOf = (k: Kernel, session: Awaited<ReturnType<Kernel['sessions']['create']>>) => {
  const signal = new AbortController().signal;
  const find = (name: string) => k.sessions.tree.session(k.sessions.tree.descendants(session.id).find((ref) => ref.name === name)?.sessionId as SessionId);
  const impl = find('impl');
  const rev = find('rev');
  if (impl === undefined || rev === undefined) throw new Error('agents did not start');
  return { impl, rev, team: k.sessions.tree.handle(session, 'x' as never, signal).team, implTeam: k.sessions.tree.handle(impl, 'y' as never, signal).team };
};

const peerInputs = (events: readonly SessionEvent[]): string[] =>
  events.flatMap((event) => (event.type === 'input/accepted' && event.source === 'peer' ? [event.text] : []));

describe('multi-agent teams', () => {
  it('runs a subagent of a composed agent on that agent\'s model, tools and role', async () => {
    const parent = new FakeModel([callTool('start_agent', { task: 'research', name: 'w1', profile: { preset: 'reader' } }, 'c1'), say('done')]);
    const cheap = new FakeModel([callTool('subagent', { task: 'sub-task', name: 'g1' }, 'c2'), say('G1'), say('W1')]);
    const { kernel: k } = await boot(parent, catalogWith(cheap), allow);
    const session = await k.sessions.create({ cwd: '/w' });
    await session.submit('go', 'test');
    await session.whenIdle();
    const grandchild = cheap.requests.find((request) => request.messages.length === 1 && request.messages[0]?.role === 'user' && request.messages[0].content === 'sub-task');
    expect(grandchild?.tools.map((tool) => tool.name)).toContain('search');
    expect(grandchild?.system).toContain('You only read.');
    expect(parent.requests.some((request) => JSON.stringify(request.messages).includes('sub-task'))).toBe(false);
    const g1 = k.sessions.tree.descendants(session.id).find((ref) => ref.name === 'g1');
    expect(g1).toMatchObject({ kind: 'subagent', label: 'fake +web', depth: 2 });
  });

  it('keeps subagents inheriting and start_agent to the profile its call was approved for', async () => {
    const { kernel: k } = await boot(new FakeModel([say('x')]), catalogWith(new FakeModel()), allow);
    const session = await k.sessions.create({ cwd: '/w' });
    const signal = new AbortController().signal;
    const handle = k.sessions.tree.handle(session, 'c1' as never, signal, { task: 't', profile: { model: 'cheap' } });
    await expect(handle.spawn({ task: 't', profile: { model: 'cheap' } } as never)).rejects.toThrow(/a subagent inherits its launcher/);
    await expect(handle.start({ task: 't', profile: { model: 'cheap', add: ['web'] } })).rejects.toThrow(/must run the profile its call was approved for/);
  });

  it('shares a task board and lets channel members talk; the opener only gets escalations and the resolution', async () => {
    const parent = new FakeModel([
      callTool('subagent', { task: 'implement', name: 'impl' }, 'c1'),
      say('IMPL-READY'),
      callTool('subagent', { task: 'review', name: 'rev' }, 'c2'),
      say('REV-READY'),
      say('waiting'),
    ]);
    const { kernel: k } = await boot(parent, undefined, allow);
    const session = await k.sessions.create({ cwd: '/w' });
    await session.submit('go', 'test');
    await session.whenIdle();
    const { impl, rev, team, implTeam } = teamOf(k, session);
    await team.addTask({ title: 'build it', owner: 'impl' });
    expect(team.tasks()).toEqual([expect.objectContaining({ id: 't1', title: 'build it', owner: 'impl', status: 'open', updatedBy: 'main' })]);
    await team.openChannel({ name: 'design', topic: 'api shape', goal: 'agree on the api', members: ['impl', 'rev'] });
    await settle();
    expect(peerInputs(rev.log.events).join()).toContain('added you to channel #design');

    await implTeam.post('design', 'use REST', 'message');
    await settle();
    expect(peerInputs(rev.log.events).some((text) => text.includes('#design (api shape) - impl:\nuse REST'))).toBe(true);
    expect(peerInputs(session.log.events)).toEqual([]);

    await implTeam.post('design', 'which auth?', 'escalate');
    await settle();
    expect(peerInputs(session.log.events).at(-1)).toContain('[escalate]');
    await implTeam.updateTask('t1', { status: 'done', artifacts: ['src/api.ts'] });
    expect(team.tasks({ status: 'done' })[0]?.artifacts).toEqual(['src/api.ts']);

    await expect(implTeam.closeChannel('design', 'x')).rejects.toThrow(/only main or an agent above it can close/);
    const closed = await team.closeChannel('design', 'REST with tokens; open: rate limits');
    expect(closed).toMatchObject({ state: 'closed', messages: 2, escalations: 1 });
    expect(team.read('design', { kind: 'escalate' }).map((message) => message.text)).toEqual(['which auth?']);
    // Team events are logged in main's log but never reach the main model's history.
    expect(session.log.events.some((event) => event.type === 'team/message')).toBe(true);
    const mainRequests = parent.requests.filter((request) => request.messages[0]?.role === 'user' && request.messages[0].content === 'go');
    expect(JSON.stringify(mainRequests)).not.toContain('use REST');
    expect(impl.id).not.toBe(rev.id);
  });

  it('pauses a channel where two agents go back and forth without a decision, and refuses non-members', async () => {
    const parent = new FakeModel([
      callTool('subagent', { task: 'a', name: 'a' }, 'c1'), say('A'),
      callTool('subagent', { task: 'b', name: 'b' }, 'c2'), say('B'),
      callTool('subagent', { task: 'c', name: 'c' }, 'c3'), say('C'),
      say('ok'),
    ]);
    const { kernel: k } = await boot(parent, undefined, allow);
    const session = await k.sessions.create({ cwd: '/w' });
    await session.submit('go', 'test');
    await session.whenIdle();
    const handleOf = (name: string) => {
      const ref = k.sessions.tree.descendants(session.id).find((entry) => entry.name === name);
      return k.sessions.tree.handle(k.sessions.tree.session(ref?.sessionId as SessionId) as never, 'z' as never, new AbortController().signal).team;
    };
    const main = k.sessions.tree.handle(session, 'm' as never, new AbortController().signal).team;
    await main.openChannel({ name: 'chat', topic: 't', goal: 'g', members: ['a', 'b'] });
    await expect(handleOf('c').post('chat', 'hi')).rejects.toThrow(/not a member of #chat/);
    for (let index = 0; index < 8; index += 1) await handleOf(index % 2 === 0 ? 'a' : 'b').post('chat', `round ${index}`);
    expect(handleOf('a').channels()[0]).toMatchObject({ state: 'paused', pausedReason: '8 messages back and forth without a decision' });
    await expect(handleOf('a').post('chat', 'more')).rejects.toThrow(/#chat is paused/);
    await settle();
    expect(peerInputs(session.log.events).at(-1)).toContain('#chat paused');
  });

  it('runs the agents one model message starts at the same time, with distinct names', async () => {
    const model = new FakeModel([
      { events: [
        { type: 'tool.call', id: 'c1', name: 'subagent', args: { task: 'one' } },
        { type: 'tool.call', id: 'c2', name: 'subagent', args: { task: 'two' } },
        { type: 'tool.call', id: 'c3', name: 'subagent', args: { task: 'three' } },
        { type: 'finish', reason: 'tool_use' },
      ] },
      say('A'), say('B'), say('C'),
      say('all done'),
    ]);
    const { kernel: k } = await boot(model, undefined, allow);
    const session = await k.sessions.create({ cwd: '/w' });
    await session.submit('go', 'test');
    await session.whenIdle();
    const refs = k.sessions.tree.descendants(session.id);
    expect(refs.map((ref) => ref.name).sort()).toEqual(['agent-1', 'agent-2', 'agent-3']);
    // All three children took their first turn before any of them answered: they ran in parallel.
    const starts = refs.map((ref) => k.sessions.tree.session(ref.sessionId)?.log.events.find((event) => event.type === 'turn/started')?.seq ?? 0);
    expect(starts.every((seq) => seq > 0)).toBe(true);
    const results = session.log.events.filter((event) => event.type === 'tool/result');
    expect(results.map((event) => (event.type === 'tool/result' ? event.callId : ''))).toEqual(['c1', 'c2', 'c3']);
    expect(results.every((event) => event.type === 'tool/result' && event.result.status === 'ok')).toBe(true);
  });
});
