import { FakeModel, blockingTool, callTool, echoTool, eventTypes, eventsOfType, fail, hang, say, testProfile } from '@unagent/testkit';
import type { MemorySessionStore, TestProfileOptions } from '@unagent/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { deriveMessages } from '@unagent/plugin-context-default';
import { createKernel, type Kernel } from '../src/index.ts';

let kernel: Kernel | undefined;
afterEach(async () => {
  await kernel?.dispose();
  kernel = undefined;
});

const setup = async (options: Partial<TestProfileOptions> & { model: FakeModel }) => {
  const { plugins, store } = testProfile({ tools: [echoTool], ...options });
  kernel = await createKernel({ plugins, session: { approvalTimeoutMs: 200 } });
  const session = await kernel.sessions.create({ cwd: '/work' });
  return { session, store: store as MemorySessionStore };
};

describe('session turn loop', () => {
  it('runs input -> model -> tool -> model and logs the full sequence', async () => {
    const model = new FakeModel([callTool('echo', { text: 'hi' }, 'c1'), say('done', 2)]);
    const { session, store } = await setup({ model });
    const deltas: string[] = [];
    session.subscribe((update) => update.kind === 'delta' && deltas.push(update.text));
    await session.submit('hello', 'test');
    await session.whenIdle();
    expect(eventTypes(session.log.events)).toEqual([
      'session/created', 'input/accepted', 'turn/started',
      'step/started', 'model/message', 'tool/requested', 'approval/requested', 'approval/resolved', 'tool/started', 'tool/result',
      'step/started', 'model/message', 'turn/completed',
    ]);
    expect(deltas).toEqual(['do', 'ne']);
    expect(model.requests[1]?.messages.at(-1)).toEqual({ role: 'tool', callId: 'c1', content: '{"text":"hi"}' });
    await session.log.flush();
    expect(deriveMessages(store.events(session.id))).toEqual(deriveMessages(session.log.events));
  });

  it('keeps streamed text when interrupted mid-stream and can continue', async () => {
    const model = new FakeModel([hang([{ type: 'text.delta', text: 'partial ans' }]), say('second')]);
    const { session } = await setup({ model });
    const hanging = model.hanging();
    await session.submit('one', 'test');
    await hanging;
    expect(session.interrupt()).toBe(true);
    await session.whenIdle();
    const [partial] = eventsOfType(session.log.events, 'model/message');
    expect(partial).toMatchObject({ partial: true, message: { text: 'partial ans', toolCalls: [] } });
    expect(eventsOfType(session.log.events, 'turn/completed')[0]?.outcome).toEqual({ status: 'interrupted', reason: 'user' });
    expect(session.state).toBe('idle');
    await session.submit('two', 'test');
    await session.whenIdle();
    expect(model.requests[1]?.messages).toEqual([
      { role: 'user', content: 'one' },
      { role: 'assistant', content: 'partial ans', toolCalls: [] },
      { role: 'user', content: 'two' },
    ]);
  });

  it('interrupts a running tool, latches the first terminal outcome and records the late result', async () => {
    const block = blockingTool();
    const model = new FakeModel([callTool('block', {}, 'c1')]);
    const { session } = await setup({ model, tools: [block] });
    await session.submit('go', 'test');
    await block.started;
    session.interrupt();
    await session.whenIdle();
    block.release();
    await new Promise((resolve) => setImmediate(resolve));
    const types = eventTypes(session.log.events);
    expect(types.filter((type) => type === 'turn/completed')).toHaveLength(1);
    expect(types.at(-1)).toBe('tool/late-result');
    expect(eventsOfType(session.log.events, 'tool/result')[0]?.result).toMatchObject({ code: 'interrupted', message: expect.stringContaining('partially') });
  });

  it('queues input submitted while a turn runs into the next turn', async () => {
    const model = new FakeModel([hang(), say('b')]);
    const { session } = await setup({ model });
    const hanging = model.hanging();
    await session.submit('a', 'test');
    await hanging;
    await session.submit('queued', 'test');
    session.interrupt();
    await session.whenIdle();
    const turns = eventsOfType(session.log.events, 'turn/started');
    expect(turns).toHaveLength(2);
    expect(model.requests[1]?.messages.at(-1)).toEqual({ role: 'user', content: 'queued' });
  });

  it('records a failed model attempt outside model history', async () => {
    const model = new FakeModel([fail('boom', [{ type: 'text.delta', text: 'x' }]), say('ok')]);
    const { session } = await setup({ model });
    await session.submit('a', 'test');
    await session.whenIdle();
    expect(eventsOfType(session.log.events, 'model/attempt')[0]).toMatchObject({ error: 'boom', partialText: 'x' });
    expect(eventsOfType(session.log.events, 'turn/completed')[0]?.outcome).toEqual({ status: 'failed', error: 'boom' });
    expect(deriveMessages(session.log.events)).toEqual([{ role: 'user', content: 'a' }]);
  });
});
