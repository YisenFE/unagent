import { FakeModel, blockingTool, callTool, echoTool, eventTypes, eventsOfType, say, testProfile, type MemorySessionStore } from '@unagent/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import type { SessionEvent } from '@unagent/contracts';
import { createKernel, type Kernel } from '../src/index.ts';

const kernels: Kernel[] = [];
afterEach(async () => {
  for (const kernel of kernels.splice(0)) await kernel.dispose();
});

const boot = async (model: FakeModel, store?: MemorySessionStore, options: Parameters<typeof testProfile>[0] extends infer O ? Partial<O> : never = {}) => {
  const { plugins, store: used } = testProfile({ model, tools: [echoTool], store, ...options });
  const kernel = await createKernel({ plugins, session: { approvalTimeoutMs: 60_000 } });
  kernels.push(kernel);
  return { kernel, store: used as MemorySessionStore };
};

/** Every model tool call has exactly one result, and every turn is closed exactly once. */
const expectConsistent = (events: readonly SessionEvent[]): void => {
  const calls = eventsOfType(events, 'model/message').flatMap((event) => event.message.toolCalls.map((call) => call.id));
  const results = eventsOfType(events, 'tool/result').map((event) => event.callId);
  expect([...results].sort()).toEqual([...calls].sort());
  const started = eventsOfType(events, 'turn/started').map((event) => event.turnId);
  expect(eventsOfType(events, 'turn/completed').map((event) => event.turnId)).toEqual(started);
};

describe('session recovery', () => {
  it('closes a call that was executing as "may have partially executed" (power loss)', async () => {
    const block = blockingTool();
    const first = await boot(new FakeModel([callTool('block', {}, 'c1')]), undefined, { tools: [block] });
    const session = await first.kernel.sessions.create({ cwd: '/w' });
    await session.submit('go', 'test');
    await block.started;
    const crashed = first.store.crashedCopy('power');
    block.release();

    const second = await boot(new FakeModel([say('checked')]), crashed, { tools: [block] });
    const { session: resumed, recovery } = await second.kernel.sessions.resume(session.id);
    expect(recovery?.interruptedCalls).toEqual(['c1']);
    const tail = resumed.log.events.slice(-3);
    expect(eventTypes(tail)).toEqual(['tool/result', 'turn/completed', 'session/resumed']);
    expect(tail[0]).toMatchObject({ result: { code: 'interrupted', message: expect.stringContaining('may have partially executed') } });
    expect(tail[1]).toMatchObject({ outcome: { status: 'interrupted', reason: 'crash' } });
    expectConsistent(resumed.log.events);
  });

  it('re-queues an accepted input whose turn never reached the disk, without duplicating it', async () => {
    const first = await boot(new FakeModel([callTool('echo', { text: 'x' }, 'c1')]), undefined, { approver: () => new Promise(() => undefined) });
    const session = await first.kernel.sessions.create({ cwd: '/w' });
    const inputId = await session.submit('go', 'test');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(eventTypes(session.log.events)).toContain('approval/requested');
    const crashed = first.store.crashedCopy('power');
    expect(eventTypes(crashed.events(session.id))).toEqual(['session/created', 'input/accepted']);

    const model = new FakeModel([say('answered')]);
    const second = await boot(model, crashed);
    const { session: resumed, recovery } = await second.kernel.sessions.resume(session.id);
    expect(recovery?.requeued).toEqual([inputId]);
    await resumed.whenIdle();
    expect(eventsOfType(resumed.log.events, 'turn/started')[0]?.inputIds).toEqual([inputId]);
    expect(model.requests[0]?.messages).toEqual([{ role: 'user', content: 'go' }]);
    expectConsistent(resumed.log.events);
  });

  it('expires an approval that was pending when the process died', async () => {
    const first = await boot(new FakeModel([callTool('echo', { text: 'x' }, 'c1')]), undefined, { approver: () => new Promise(() => undefined) });
    const session = await first.kernel.sessions.create({ cwd: '/w' });
    await session.submit('go', 'test');
    await new Promise((resolve) => setTimeout(resolve, 20));
    await session.log.flush();
    const crashed = first.store.crashedCopy('process');

    const model = new FakeModel([say('ok')]);
    const second = await boot(model, crashed);
    const { session: resumed, recovery } = await second.kernel.sessions.resume(session.id);
    expect(recovery?.expiredApprovals).toHaveLength(1);
    expect(eventTypes(resumed.log.events.slice(-4))).toEqual(['approval/resolved', 'tool/result', 'turn/completed', 'session/resumed']);
    expect(resumed.log.events.at(-3)).toMatchObject({ result: { message: expect.stringContaining('not executed') } });
    await resumed.submit('again', 'test');
    await resumed.whenIdle();
    expect(model.requests[0]?.messages.slice(-3)).toEqual([
      { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'echo', args: { text: 'x' } }] },
      { role: 'tool', callId: 'c1', content: '[error:interrupted] daemon stopped; the call was not executed' },
      { role: 'user', content: 'again' },
    ]);
  });

  it('returns the live session without appending anything when it is already loaded', async () => {
    const { kernel } = await boot(new FakeModel());
    const session = await kernel.sessions.create({ cwd: '/w' });
    const before = session.log.lastSeq;
    expect(await kernel.sessions.resume(session.id)).toEqual({ session, recovery: null });
    expect(session.log.lastSeq).toBe(before);
  });
});
