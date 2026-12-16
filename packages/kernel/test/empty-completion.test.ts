import { definePlugin, deriveMessages, type ContextCompactor, type ContextProvider, type PluginEntry } from '@unagent/contracts';
import { FakeModel, say, testProfile } from '@unagent/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { createKernel, type Kernel } from '../src/index.ts';

let kernel: Kernel | undefined;
afterEach(async () => {
  await kernel?.dispose();
  kernel = undefined;
});

const thinking = (text: string) => ({ type: 'reasoning.delta', text }) as const;
const emptyReply = (finish: 'stop' | 'length' = 'stop') => ({
  events: [thinking('a half-finished thought'), { type: 'finish', reason: finish } as const],
});

/** Context projection that can shrink to a checkpoint once the compactor runs. */
const shrinkableContext = (state: { shrunk: boolean }): PluginEntry => ({
  plugin: definePlugin({
    name: 'shrink-context',
    provides: ['context'],
    resolveConfig: () => undefined,
    apply: (ctx) => {
      const provider: ContextProvider = {
        contract: 'context@1',
        project: (events) => (state.shrunk ? [{ role: 'user', content: 'checkpoint' }] : deriveMessages(events)),
      };
      ctx.provide('context', provider);
    },
  }),
});

const compactorPlugin = (compactor: ContextCompactor): PluginEntry => ({
  plugin: definePlugin({
    name: compactor.owner,
    provides: ['contextCompactor'],
    resolveConfig: () => undefined,
    apply: (ctx) => ctx.provide('contextCompactor', compactor),
  }),
});

const profileWithoutDefaultContext = (model: FakeModel): PluginEntry[] =>
  testProfile({ model }).plugins.filter((entry) => entry.plugin.name !== 'context-default');

describe('context pressure from real usage', () => {
  it('salvages on the last provider usage even when the char estimate is under the ratio', async () => {
    const model = new FakeModel([
      { events: [{ type: 'usage', input: 950, output: 5 }, { type: 'text.delta', text: 'ok' }, { type: 'finish', reason: 'stop' }] },
      say('recovered answer'),
    ]);
    const state = { shrunk: false, calls: 0 };
    const compactor: ContextCompactor = {
      contract: 'context-compactor@1',
      owner: 'usage-compactor',
      triggerRatio: 0.8,
      async salvage() {
        state.calls += 1;
        state.shrunk = true;
        return true;
      },
    };
    kernel = await createKernel({
      plugins: [...profileWithoutDefaultContext(model), shrinkableContext(state), compactorPlugin(compactor)],
      session: { maxContextTokens: 1000 },
    });
    const session = await kernel.sessions.create({ cwd: '/w' });
    await session.submit('first', 'test');
    await session.whenIdle();
    await session.submit('second', 'test');
    await session.whenIdle();
    expect(state.calls).toBe(1);
    expect(model.requests.at(-1)?.messages).toEqual([{ role: 'user', content: 'checkpoint' }]);
  });
});

describe('empty terminal completion recovery', () => {
  it('retries once when the model returns reasoning only and then answers', async () => {
    const model = new FakeModel([emptyReply('length'), say('real answer')]);
    kernel = await createKernel({ plugins: testProfile({ model }).plugins });
    const session = await kernel.sessions.create({ cwd: '/w' });
    await session.submit('go', 'test');
    await session.whenIdle();

    const messages = session.log.events.filter((e) => e.type === 'model/message');
    expect(messages).toHaveLength(2);
    expect(messages[0]).toMatchObject({ message: { text: '', finishReason: 'length' } });
    expect(messages[1]).toMatchObject({ message: { text: 'real answer' } });
    expect(model.requests).toHaveLength(2);
    expect(session.log.events.at(-1)).toMatchObject({ type: 'turn/completed', outcome: { status: 'completed' } });
  });

  it('fails the turn loudly when the retry is still empty instead of completing silently', async () => {
    const model = new FakeModel([emptyReply(), emptyReply()]);
    kernel = await createKernel({ plugins: testProfile({ model }).plugins });
    const session = await kernel.sessions.create({ cwd: '/w' });
    await session.submit('go', 'test');
    await session.whenIdle();

    expect(session.log.events.at(-1)).toMatchObject({
      type: 'turn/completed',
      outcome: { status: 'failed', error: expect.stringContaining('no answer or tool call') },
    });
    expect(session.log.events.some((e) => e.type === 'model/attempt' && e.error.includes('no answer or tool call'))).toBe(true);
    expect(model.requests).toHaveLength(2);
  });

  it('runs salvage and retries when an empty reply arrives with a compactor registered', async () => {
    const model = new FakeModel([emptyReply(), say('after compact')]);
    const state = { shrunk: false, calls: 0 };
    const compactor: ContextCompactor = {
      contract: 'context-compactor@1',
      owner: 'empty-compactor',
      triggerRatio: 0.85,
      async salvage() {
        state.calls += 1;
        state.shrunk = true;
        return true;
      },
    };
    kernel = await createKernel({
      plugins: [...profileWithoutDefaultContext(model), shrinkableContext(state), compactorPlugin(compactor)],
      session: { maxContextTokens: 100_000 },
    });
    const session = await kernel.sessions.create({ cwd: '/w' });
    await session.submit('go', 'test');
    await session.whenIdle();

    expect(state.calls).toBe(1);
    expect(model.requests.at(-1)?.messages).toEqual([{ role: 'user', content: 'checkpoint' }]);
    expect(session.log.events.at(-1)).toMatchObject({ type: 'turn/completed', outcome: { status: 'completed' } });
  });
});
