import { definePlugin, type CommandDefinition, type PluginEntry, type SessionHandle } from '@unagent/contracts';
import { commandsCore } from '@unagent/plugin-commands-core';
import { createClientApprovals } from '@unagent/plugin-approval-client';
import { FakeModel, MemorySessionStore, callTool, echoTool, eventsOfType, say, servicePlugin, testProfile } from '@unagent/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { createKernel, localPrincipal, type Kernel, type Principal } from '../src/index.ts';

let kernel: Kernel | undefined;
afterEach(async () => {
  await kernel?.dispose();
  kernel = undefined;
});

const me = localPrincipal('user');
const writeTool = { ...echoTool, name: 'write', annotations: { destructive: true } };

/** Real approval-client policy (no interactive answers needed for allow/deny lists and modes). */
const approvals = (): PluginEntry[] => {
  const { approver, inbox } = createClientApprovals({ mode: 'ask', allowTools: [], denyTools: [] });
  return [servicePlugin('approver', approver), servicePlugin('approvalInbox', inbox)];
};

const boot = async (model: FakeModel, store = new MemorySessionStore(), extra: PluginEntry[] = []) => {
  const { plugins } = testProfile({ model, tools: [echoTool, writeTool], approver: null, store });
  kernel = await createKernel({ plugins: [...plugins, ...approvals(), { plugin: commandsCore }, ...extra] });
  return kernel;
};

const command = (k: Kernel, id: Parameters<Kernel['bus']['runCommand']>[1], args: string, principal: Principal = me) =>
  k.bus.runCommand(principal, id, 'approval', args);

const printed = (result: Awaited<ReturnType<typeof command>>): string =>
  result.actions.map((action) => (action.type === 'print' ? action.text : '')).join('\n');

describe('SessionHandle and /approval', () => {
  it('changes approval for the session through a logged event', async () => {
    const model = new FakeModel([callTool('write', { text: 'x' }, 'c1'), say('done')]);
    const k = await boot(model);
    const session = await k.sessions.create({ cwd: '/w' });
    expect(printed(await command(k, session.id, ''))).toContain('profile default');
    expect(printed(await command(k, session.id, 'allow write'))).toContain('allow write');
    expect(eventsOfType(session.log.events, 'approval/policy-changed')[0]).toMatchObject({ policy: { allowTools: ['write'], denyTools: [] }, by: 'user' });
    await session.submit('go', 'test');
    await session.whenIdle();
    expect(eventsOfType(session.log.events, 'approval/resolved')[0]).toMatchObject({ decision: 'allow', by: 'approval-client:allow-list' });
    expect(session.info().sessionApproval).toEqual({ allowTools: ['write'], denyTools: [] });
  });

  it('denies a tool for the session in the kernel, before gates or the approver run', async () => {
    const model = new FakeModel([callTool('echo', { text: 'x' }, 'c1'), say('done')]);
    const k = await boot(model);
    const session = await k.sessions.create({ cwd: '/w' });
    await command(k, session.id, 'allow-all');
    await command(k, session.id, 'deny echo');
    await session.submit('go', 'test');
    await session.whenIdle();
    expect(eventsOfType(session.log.events, 'tool/result')[0]?.result).toMatchObject({ code: 'denied', message: expect.stringContaining('denied for this session') });
    expect(eventsOfType(session.log.events, 'approval/requested')).toEqual([]);
  });

  it('keeps the override after a restart and forgets it on reset', async () => {
    const store = new MemorySessionStore();
    let k = await boot(new FakeModel(), store);
    const session = await k.sessions.create({ cwd: '/w' });
    await command(k, session.id, 'deny write');
    await session.log.flush();
    await k.dispose();
    k = await boot(new FakeModel(), store);
    const { session: resumed } = await k.sessions.resume(session.id);
    expect(resumed.approvalPolicy()).toEqual({ allowTools: [], denyTools: ['write'] });
    expect(printed(await command(k, resumed.id, 'reset'))).toContain('profile default');
    expect(resumed.approvalPolicy()).toBeNull();
  });

  it('needs session.approve to change approval and rejects bad arguments without logging', async () => {
    const k = await boot(new FakeModel());
    const session = await k.sessions.create({ cwd: '/w' });
    const readOnly: Principal = { id: 'viewer', grants: new Set(['session.read', 'session.command']) };
    await expect(command(k, session.id, 'allow-all', readOnly)).rejects.toThrow(/viewer lacks session.approve/);
    expect(printed(await command(k, session.id, 'everything please'))).toContain('usage: /approval');
    expect(eventsOfType(session.log.events, 'approval/policy-changed')).toEqual([]);
  });

  it('revokes the handle once the command returns', async () => {
    let kept: SessionHandle | undefined;
    const leak: CommandDefinition = { name: 'leak', description: 'keeps its handle', run: async (ctx) => {
      kept = ctx.session;
      return { actions: [] };
    } };
    const plugin: PluginEntry = { plugin: definePlugin({ name: 'leaky', inject: ['commands'], resolveConfig: () => undefined, apply: (ctx) => ctx.effect(() => ctx.get('commands').register(leak)) }) };
    const k = await boot(new FakeModel(), new MemorySessionStore(), [plugin]);
    const session = await k.sessions.create({ cwd: '/w' });
    await k.bus.runCommand(me, session.id, 'leak', '');
    expect(kept?.signal.aborted).toBe(true);
    await expect(kept?.setApprovalPolicy(null)).rejects.toThrow(/no longer works/);
    expect(() => kept?.approvalPolicy()).toThrow(/no longer works/);
  });

  it('lets a command append only events its own plugin declared', async () => {
    const results: string[] = [];
    const noteCommand = (name: string): CommandDefinition => ({ name, description: name, run: async (ctx) => {
      results.push(await ctx.session.appendEvent('notes/added', { text: name }).then(() => 'ok', (error: unknown) => String(error)));
      return { actions: [] };
    } });
    const owner: PluginEntry = { plugin: definePlugin({
      name: 'notes', inject: ['commands'], events: [{ name: 'notes/added', schema: { type: 'object' }, modelVisible: false, ignorable: true }],
      resolveConfig: () => undefined, apply: (ctx) => ctx.effect(() => ctx.get('commands').register(noteCommand('note'))),
    }) };
    const intruder: PluginEntry = { plugin: definePlugin({
      name: 'intruder', inject: ['commands'], resolveConfig: () => undefined,
      apply: (ctx) => ctx.effect(() => ctx.get('commands').register({ ...noteCommand('spoof'), owner: 'notes' })),
    }) };
    const k = await boot(new FakeModel(), new MemorySessionStore(), [owner, intruder]);
    const session = await k.sessions.create({ cwd: '/w' });
    await k.bus.runCommand(me, session.id, 'note', '');
    await k.bus.runCommand(me, session.id, 'spoof', '');
    expect(results[0]).toBe('ok');
    expect(results[1]).toMatch(/plugin intruder did not declare event "notes\/added"/);
    expect(session.log.events.filter((event) => event.type === 'plugin/event')).toHaveLength(1);
  });
});
