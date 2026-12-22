import { definePlugin, deriveMessages, type CompactProgress, type ContextCompactor, type ContextProvider, type PluginEntry } from '@unagent/contracts';
import { FakeModel, say, testProfile } from '@unagent/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { createKernel, type Kernel } from '../src/index.ts';

let kernel: Kernel | undefined;
afterEach(async () => {
  await kernel?.dispose();
  kernel = undefined;
});

/** Replaces context-default with a projection a salvage flag can shrink. */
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

describe('automatic compaction salvage', () => {
  it('calls the compactor once when over the limit, rebuilds and continues the turn', async () => {
    const model = new FakeModel([say('x'.repeat(6000)), say('recovered answer')]);
    const state = { shrunk: false, calls: 0 };
    const progress: CompactProgress[] = [];
    const compactor: ContextCompactor = {
      contract: 'context-compactor@1',
      owner: 'shrink-compactor',
      async salvage(ctx) {
        state.calls += 1;
        ctx.report({ phase: 'summarizing', text: 'working' });
        state.shrunk = true;
        return true;
      },
    };
    kernel = await createKernel({
      plugins: [...profileWithoutDefaultContext(model), shrinkableContext(state), compactorPlugin(compactor)],
      session: { maxContextTokens: 1000 },
    });
    const session = await kernel.sessions.create({ cwd: '/w' });
    session.subscribe((update) => {
      if (update.kind === 'compact') progress.push(update.progress);
    });

    await session.submit('build a long history', 'test');
    await session.whenIdle();
    await session.submit('next question', 'test');
    await session.whenIdle();

    expect(state.calls).toBe(1);
    expect(progress.map((p) => p.phase)).toContain('summarizing');
    const lastTurn = session.log.events.filter((e) => e.type === 'turn/completed').at(-1);
    expect(lastTurn).toMatchObject({ type: 'turn/completed', outcome: { status: 'completed' } });
    // The request after salvage projects the shrunk history.
    const finalRequest = model.requests.at(-1);
    expect(finalRequest?.messages).toEqual([{ role: 'user', content: 'checkpoint' }]);
  });

  it('rebuilds and continues when salvage declines after a concurrent compaction shrank history', async () => {
    // Simulates the serialized race ordering: another (/compact) checkpoint was
    // already applied, so this salvage reports false but the rebuilt request fits.
    const model = new FakeModel([say('x'.repeat(6000)), say('recovered answer')]);
    const state = { shrunk: false, calls: 0 };
    const compactor: ContextCompactor = {
      contract: 'context-compactor@1',
      owner: 'late-shrink-compactor',
      async salvage(ctx) {
        state.calls += 1;
        state.shrunk = true;
        ctx.report({ phase: 'skipped', text: 'already compacted' });
        return false;
      },
    };
    kernel = await createKernel({
      plugins: [...profileWithoutDefaultContext(model), shrinkableContext(state), compactorPlugin(compactor)],
      session: { maxContextTokens: 1000 },
    });
    const session = await kernel.sessions.create({ cwd: '/w' });
    await session.submit('build a long history', 'test');
    await session.whenIdle();
    await session.submit('next question', 'test');
    await session.whenIdle();

    expect(state.calls).toBe(1);
    const lastTurn = session.log.events.filter((e) => e.type === 'turn/completed').at(-1);
    expect(lastTurn).toMatchObject({ type: 'turn/completed', outcome: { status: 'completed' } });
    const finalRequest = model.requests.at(-1);
    expect(finalRequest?.messages).toEqual([{ role: 'user', content: 'checkpoint' }]);
  });

  it('triggers at the compactor high-water ratio even below the hard limit', async () => {
    const model = new FakeModel([say('y'.repeat(20_000)), say('answer')]);
    const state = { shrunk: false, calls: 0 };
    const compactor: ContextCompactor = {
      contract: 'context-compactor@1',
      owner: 'ratio-compactor',
      triggerRatio: 0.5,
      async salvage() {
        state.calls += 1;
        state.shrunk = true;
        return true;
      },
    };
    kernel = await createKernel({
      plugins: [...profileWithoutDefaultContext(model), shrinkableContext(state), compactorPlugin(compactor)],
      session: { maxContextTokens: 4000 },
    });
    const session = await kernel.sessions.create({ cwd: '/w' });
    await session.submit('long', 'test');
    await session.whenIdle();
    await session.submit('again', 'test');
    await session.whenIdle();
    expect(state.calls).toBe(1);
    const lastTurn = session.log.events.filter((e) => e.type === 'turn/completed').at(-1);
    expect(lastTurn).toMatchObject({ outcome: { status: 'completed' } });
  });

  it('fails normally when no compactor is registered', async () => {
    const model = new FakeModel([say('z'.repeat(6000))]);
    kernel = await createKernel({ plugins: testProfile({ model }).plugins, session: { maxContextTokens: 500 } });
    const session = await kernel.sessions.create({ cwd: '/w' });
    await session.submit('q', 'test');
    await session.whenIdle();
    await session.submit('q2', 'test');
    await session.whenIdle();
    const failed = session.log.events.some((e) => e.type === 'turn/completed' && e.outcome.status === 'failed' && e.outcome.error.includes('above the 500 token limit'));
    expect(failed).toBe(true);
  });
});
