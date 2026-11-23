import { definePlugin, type ContextProvider, type PluginEntry } from '@unagent/contracts';
import { deriveMessages } from '@unagent/plugin-context-default';
import { FakeModel, say, testProfile } from '@unagent/testkit';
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

  it('refuses a profile without a context provider or with an unsupported version', async () => {
    const { plugins } = testProfile({ model: new FakeModel() });
    await expect(createKernel({ plugins: withoutDefaultContext(plugins) })).rejects.toThrow(/no plugin provides "context"; add context-default/);
    const old = { contract: 'context@0', project: () => [] } as unknown as ContextProvider;
    await expect(createKernel({ plugins: [...withoutDefaultContext(plugins), contextPlugin(old)] })).rejects.toThrow(/must implement context@1/);
  });
});

describe('required capabilities', () => {
  it('refuses a profile without a workspace, model or store', async () => {
    const { plugins } = testProfile({ model: new FakeModel() });
    const without = (name: string) => plugins.filter((entry) => entry.plugin.name !== name);
    await expect(createKernel({ plugins: without('test-workspace') })).rejects.toThrow(/no plugin provides "workspace"; add workspace-local/);
    await expect(createKernel({ plugins: without('test-model') })).rejects.toThrow(/no plugin provides "model"/);
    await expect(createKernel({ plugins: without('test-store') })).rejects.toThrow(/no plugin provides "store"/);
  });
});
