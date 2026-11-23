import { definePlugin, type ContextProvider, type PluginEntry } from '@unagent/contracts';
import { deriveMessages } from '@unagent/plugin-context-default';
import { FakeModel, eventsOfType, say, testProfile } from '@unagent/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { createKernel, type Kernel } from '../src/index.ts';

let kernel: Kernel | undefined;
afterEach(async () => {
  await kernel?.dispose();
  kernel = undefined;
});

const contextPlugin = (provider: ContextProvider): PluginEntry => ({
  plugin: definePlugin({ name: 'test-context', provides: ['context'], resolveConfig: () => undefined, apply: (ctx) => ctx.provide('context', provider) }),
});

/** testProfile adds context-default; drop it so a replacement can provide `context`. */
const withoutDefaultContext = (plugins: PluginEntry[]): PluginEntry[] => plugins.filter((entry) => entry.plugin.name !== 'context-default');

describe('context@1', () => {
  it('lets a replacement plugin decide what the model sees', async () => {
    const model = new FakeModel([say('first'), say('second')]);
    const { plugins } = testProfile({ model });
    // Keeps only the latest user message: a crude stand-in for compaction.
    const lastUserOnly: ContextProvider = { contract: 'context@1', project: (events) => deriveMessages(events).filter((m) => m.role === 'user').slice(-1) };
    kernel = await createKernel({ plugins: [...withoutDefaultContext(plugins), contextPlugin(lastUserOnly)] });
    const session = await kernel.sessions.create({ cwd: '/w' });
    await session.submit('one', 'test');
    await session.whenIdle();
    await session.submit('two', 'test');
    await session.whenIdle();
    expect(model.requests[1]?.messages).toEqual([{ role: 'user', content: 'two' }]);
  });

  it('fails the turn when no plugin provides context or it implements an unsupported version', async () => {
    const { plugins } = testProfile({ model: new FakeModel() });
    kernel = await createKernel({ plugins: withoutDefaultContext(plugins) });
    const missing = await kernel.sessions.create({ cwd: '/w' });
    await missing.submit('go', 'test');
    await missing.whenIdle();
    expect(eventsOfType(missing.log.events, 'turn/completed')[0]?.outcome).toMatchObject({ status: 'failed', error: expect.stringContaining('context-default') });
    await kernel.dispose();

    const old = { contract: 'context@0', project: () => [] } as unknown as ContextProvider;
    kernel = await createKernel({ plugins: [...withoutDefaultContext(plugins), contextPlugin(old)] });
    const wrong = await kernel.sessions.create({ cwd: '/w' });
    await wrong.submit('go', 'test');
    await wrong.whenIdle();
    expect(eventsOfType(wrong.log.events, 'turn/completed')[0]?.outcome).toMatchObject({ status: 'failed', error: expect.stringContaining('context@1') });
  });
});

describe('required capabilities', () => {
  it('refuses to create a session when no plugin provides a workspace', async () => {
    const { plugins } = testProfile({ model: new FakeModel() });
    kernel = await createKernel({ plugins: plugins.filter((entry) => entry.plugin.name !== 'test-workspace') });
    await expect(kernel.sessions.create({ cwd: '/w' })).rejects.toThrow(/no plugin provides "workspace"; add workspace-local to the profile/);
  });
});
