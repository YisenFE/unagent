import { definePlugin, isHarnessError, type AgentLoop, type ModelEvent, type PluginEntry, type TurnHandle } from '@unagent/contracts';
import { FakeModel, blockingTool, callTool, echoTool, eventTypes, eventsOfType, say, testProfile } from '@unagent/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { INTERRUPT_GRACE_MS, createKernel, type Kernel } from '../src/index.ts';

let kernel: Kernel | undefined;
afterEach(async () => {
  await kernel?.dispose();
  kernel = undefined;
});

const loopPlugin = (runTurn: AgentLoop['runTurn'], contract = 'agent-loop@1'): PluginEntry => ({
  plugin: definePlugin({
    name: 'test-loop',
    provides: ['agentLoop'],
    resolveConfig: () => undefined,
    apply: (ctx) => ctx.provide('agentLoop', { contract, runTurn } as AgentLoop),
  }),
});

const twoCalls = (first: string, second: string): { events: ModelEvent[] } => ({
  events: [
    { type: 'tool.call', id: 'c1', name: first, args: {} },
    { type: 'tool.call', id: 'c2', name: second, args: {} },
    { type: 'finish', reason: 'tool_use' },
  ],
});

const start = async (model: FakeModel, loop: PluginEntry, tools = [echoTool]) => {
  const { plugins } = testProfile({ model, tools, loop });
  kernel = await createKernel({ plugins });
  const session = await kernel.sessions.create({ cwd: '/w' });
  await session.submit('go', 'test');
  return session;
};

const codeOf = async (run: () => unknown): Promise<string | undefined> => {
  try {
    await run();
    return undefined;
  } catch (error) {
    return isHarnessError(error) ? error.code : String(error);
  }
};

describe('TurnHandle', () => {
  it('logs every tool/requested first and writes results in issue order when calls finish out of order', async () => {
    const slow = blockingTool('slow');
    const fast = blockingTool('fast');
    const session = await start(new FakeModel([twoCalls('slow', 'fast'), say('done')]), loopPlugin(async (turn) => {
      const result = await turn.callModel();
      if (result.kind !== 'message') return { status: 'failed', error: 'no message' };
      await Promise.all(result.message.toolCalls.map((call) => turn.runTool(call.id)));
      await turn.callModel();
      return { status: 'completed' };
    }), [slow, fast]);
    await Promise.all([slow.started, fast.started]);
    fast.release();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(eventsOfType(session.log.events, 'tool/result')).toEqual([]);
    slow.release();
    await session.whenIdle();
    const types = eventTypes(session.log.events);
    expect(types.indexOf('tool/requested', types.indexOf('tool/requested') + 1)).toBeLessThan(types.indexOf('approval/requested'));
    expect(eventsOfType(session.log.events, 'tool/result').map((event) => event.callId)).toEqual(['c1', 'c2']);
    expect(eventsOfType(session.log.events, 'turn/completed')[0]?.outcome).toEqual({ status: 'completed' });
  });

  it('rejects calls that break the contract', async () => {
    const codes: (string | undefined)[] = [];
    const session = await start(new FakeModel([twoCalls('echo', 'echo'), say('done')]), loopPlugin(async (turn) => {
      const result = await turn.callModel();
      if (result.kind !== 'message') return { status: 'failed', error: 'no message' };
      codes.push(await codeOf(() => turn.runTool('nope' as never)));
      codes.push(await codeOf(() => turn.runTool('c2' as never)));
      codes.push(await codeOf(() => turn.callModel()));
      await turn.runTool('c1' as never);
      codes.push(await codeOf(() => turn.runTool('c1' as never)));
      await turn.runTool('c2' as never);
      await turn.callModel();
      return { status: 'completed' };
    }));
    await session.whenIdle();
    expect(codes).toEqual(['contract_violation', 'contract_violation', 'contract_violation', 'contract_violation']);
    expect(eventsOfType(session.log.events, 'tool/result').map((event) => event.callId)).toEqual(['c1', 'c2']);
  });

  it('closes open calls and fails the turn when the loop throws, then revokes the handle', async () => {
    let kept: TurnHandle | undefined;
    const session = await start(new FakeModel([callTool('echo', { text: 'x' }, 'c1')]), loopPlugin(async (turn) => {
      kept = turn;
      await turn.callModel();
      throw new Error('loop bug');
    }));
    await session.whenIdle();
    expect(eventsOfType(session.log.events, 'turn/completed')[0]?.outcome).toEqual({ status: 'failed', error: 'loop bug' });
    expect(eventsOfType(session.log.events, 'tool/result')[0]).toMatchObject({ callId: 'c1', result: { code: 'interrupted', message: 'turn failed; the call was not executed' } });
    const before = session.log.lastSeq;
    expect(await codeOf(() => kept?.callModel())).toBe('handle_revoked');
    expect(await codeOf(() => kept?.history())).toBe('handle_revoked');
    expect(session.log.lastSeq).toBe(before);
  });

  it('fails the turn when the loop does not implement a supported contract or returns an unknown outcome', async () => {
    const wrongContract = await start(new FakeModel(), loopPlugin(async () => ({ status: 'completed' }), 'agent-loop@0'));
    await wrongContract.whenIdle();
    expect(eventsOfType(wrongContract.log.events, 'turn/completed')[0]?.outcome).toMatchObject({ status: 'failed', error: expect.stringContaining('agent-loop@1') });
    await kernel?.dispose();
    const garbage = await start(new FakeModel(), loopPlugin(async () => ({ status: 'done' }) as never));
    await garbage.whenIdle();
    expect(eventsOfType(garbage.log.events, 'turn/completed')[0]?.outcome).toMatchObject({ status: 'failed', error: 'agent loop returned an unknown turn outcome' });
  });

  it('ends the turn as interrupted when the loop ignores an interrupt past the grace period', async () => {
    let release = (): void => undefined;
    let lateCode: string | undefined;
    const session = await start(new FakeModel([callTool('echo', { text: 'x' }, 'c1')]), loopPlugin(async (turn) => {
      await turn.callModel();
      await new Promise<void>((resolve) => (release = resolve));
      lateCode = await codeOf(() => turn.runTool('c1' as never));
      return { status: 'completed' };
    }));
    while (eventsOfType(session.log.events, 'tool/requested').length === 0) await new Promise((resolve) => setTimeout(resolve, 5));
    const started = Date.now();
    session.interrupt();
    await session.whenIdle();
    expect(Date.now() - started).toBeGreaterThanOrEqual(INTERRUPT_GRACE_MS - 50);
    expect(eventsOfType(session.log.events, 'turn/completed')[0]?.outcome).toEqual({ status: 'interrupted', reason: 'user' });
    expect(eventsOfType(session.log.events, 'tool/result')[0]?.result).toMatchObject({ message: 'turn interrupted; the call was not executed' });
    const before = session.log.lastSeq;
    release();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(lateCode).toBe('handle_revoked');
    expect(session.log.lastSeq).toBe(before);
  }, 15_000);
});
