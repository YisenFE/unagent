import {
  definePlugin,
  type CommandResult,
  type DiscoveredModel,
  type ModelProvider,
  type PluginEntry,
} from '@unagent/contracts';
import { FakeModel, testProfile } from '@unagent/testkit';
import { commandsCore } from '@unagent/plugin-commands-core';
import { afterEach, describe, expect, it } from 'vitest';
import { createKernel, localPrincipal, type Kernel, type ModelEntrySpec } from '../src/index.ts';

const me = localPrincipal('test');
const kernels: Kernel[] = [];

afterEach(async () => {
  for (const kernel of kernels.splice(0)) await kernel.dispose();
});

const entry = (name: string, provider: ModelProvider, contextWindow = 128_000): ModelEntrySpec => ({
  name,
  provider: name,
  description: '',
  contextWindow,
  plugin: definePlugin({
    name: `model-${name}`,
    provides: ['model'],
    resolveConfig: () => undefined,
    apply(ctx) {
      ctx.provide('model', provider);
    },
  }),
});

const served = (name: string): DiscoveredModel => {
  const spec = entry(name, new FakeModel([]));
  return {
    name: spec.name,
    provider: spec.provider,
    description: '',
    contextWindow: spec.contextWindow,
    plugin: spec.plugin,
    config: { baseUrl: 'https://relay.test/v1', model: name },
  };
};

const sourcePlugin = (list: () => Promise<DiscoveredModel[]>): PluginEntry => ({
  plugin: definePlugin({
    name: 'test-model-source',
    provides: ['modelSource'],
    resolveConfig: () => undefined,
    apply(ctx) {
      ctx.provide('modelSource', { list });
    },
  }),
});

const boot = async (list: () => Promise<DiscoveredModel[]>): Promise<Kernel> => {
  const { plugins } = testProfile({ model: new FakeModel([]) });
  const kernel = await createKernel({
    plugins: [...plugins, { plugin: commandsCore }, sourcePlugin(list)],
    models: [entry('alpha', new FakeModel([]), 1_000_000)],
    selectedModel: 'alpha',
  });
  kernels.push(kernel);
  return kernel;
};

const tabsOf = (result: CommandResult): string[] | undefined => {
  const action = result.actions[0];
  if (action?.type !== 'menu') return undefined;
  return action.menu.tabs?.map((tab) => tab.label);
};

describe('model discovery refresh', () => {
  it('refreshes on each /model open, preserves the list on failure, and drops removed models', async () => {
    let calls = 0;
    const list = async (): Promise<DiscoveredModel[]> => {
      calls += 1;
      if (calls === 1) return [];
      if (calls === 2) return [served('beta')];
      if (calls === 3) throw new Error('relay unavailable');
      return [];
    };
    const kernel = await boot(list);
    const session = await kernel.sessions.create({ cwd: '/w' });
    const open = () => kernel.bus.runCommand(me, session.id, 'model', '');
    expect(calls).toBe(1);

    expect(tabsOf(await open())).toEqual(['alpha', 'beta']);
    expect(calls).toBe(2);
    expect(session.models().map((choice) => choice.name)).toEqual(['alpha', 'beta']);

    // Switching provider tabs uses the already-refreshed menu and must not refetch.
    await kernel.bus.runCommand(me, session.id, 'model', '#beta');
    expect(calls).toBe(2);

    expect(tabsOf(await open())).toEqual(['alpha', 'beta']);
    expect(calls).toBe(3);

    expect(tabsOf(await open())).toBeUndefined();
    expect(calls).toBe(4);
    expect(session.models().map((choice) => choice.name)).toEqual(['alpha']);
  });
});
