import { definePlugin, type ModelProvider } from '@unagent/contracts';
import { FakeModel, MemorySessionStore, testProfile } from '@unagent/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createKernel,
  createModelDirectory,
  Scope,
  type Kernel,
  type KernelOptions,
  type ModelEntrySpec,
  type SessionConfig,
} from '../src/index.ts';

const kernels: Kernel[] = [];
const directoryScopes: Scope[] = [];

afterEach(async () => {
  for (const kernel of kernels.splice(0)) await kernel.dispose();
  for (const scope of directoryScopes.splice(0)) await scope.dispose();
});

/** A tiny model provider: an id plus the required stream method. */
const tinyProvider = (id: string): ModelProvider => ({
  id,
  async *stream() {
    yield { type: 'finish', reason: 'stop' } as const;
  },
});

/** One explicit model entry served by a plugin that provides the given provider. */
const hookEntry = (provider: ModelProvider): ModelEntrySpec => ({
  name: 'hook-model',
  provider: 'hook-provider',
  description: 'one fake model for the session-models hook',
  contextWindow: 4_096,
  plugin: definePlugin({
    name: 'hook-tiny-model',
    provides: ['model'],
    resolveConfig: () => undefined,
    apply(ctx) {
      ctx.provide('model', provider);
    },
  }),
});

/** Builds the hook's directory on its own scope, tracked for disposal. */
const makeDirectory = (provider: ModelProvider) => {
  const scope = new Scope('d');
  directoryScopes.push(scope);
  return createModelDirectory(scope, [hookEntry(provider)]);
};

interface BootOptions {
  store?: MemorySessionStore;
  session?: KernelOptions['session'];
  resolveSessionModels?: KernelOptions['resolveSessionModels'];
}

const boot = async (options: BootOptions = {}): Promise<Kernel> => {
  const { plugins } = testProfile({
    model: new FakeModel([]),
    ...(options.store === undefined ? {} : { store: options.store }),
  });
  const kernel = await createKernel({
    plugins,
    ...(options.session === undefined ? {} : { session: options.session }),
    ...(options.resolveSessionModels === undefined ? {} : { resolveSessionModels: options.resolveSessionModels }),
  });
  kernels.push(kernel);
  return kernel;
};

interface ResolveCall {
  scope: Scope;
  config: SessionConfig;
  isNew: boolean;
}

describe('KernelOptions.resolveSessionModels', () => {
  it('runs for a created session with isNew=true and the resolved config, and binds its directory', async () => {
    const directory = makeDirectory(tinyProvider('hook-id'));
    const calls: ResolveCall[] = [];

    const kernel = await boot({
      session: () => ({ maxSteps: 11 }),
      resolveSessionModels: (args) => {
        calls.push({ scope: args.scope, config: args.config, isNew: args.isNew });
        return { directory };
      },
    });

    const session = await kernel.sessions.create({ cwd: '/w' });

    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ isNew: true });
    expect(calls[0]?.config.maxSteps).toBe(11);
    expect(calls[0]?.scope).toBeInstanceOf(Scope);

    expect(session.models()).toHaveLength(1);
    expect(session.models().map((choice) => choice.name)).toEqual(['hook-model']);
    expect(session.models()[0]).toMatchObject({
      name: 'hook-model',
      provider: 'hook-provider',
      contextWindow: 4_096,
    });
  });

  it('uses the returned defaultModel and the fresh scope provider without changing approval', async () => {
    const directory = makeDirectory(tinyProvider('fresh-id'));

    const kernel = await boot({
      resolveSessionModels: async (args) => {
        // Mirror the daemon: open the fresh selection and shadow the profile model.
        const opened = await directory.open('hook-model');
        args.scope.provide('model', opened.provider);
        return { directory, defaultModel: 'hook-model' };
      },
    });

    const session = await kernel.sessions.create({ cwd: '/w' });

    // ModelSwitcher adopts the hook's default name before any logged switch.
    expect(session.modelName()).toBe('hook-model');
    // The shadowed session-scope provider is what info() resolves.
    expect(session.info().model).toBe('fresh-id');
    expect(session.models().map((choice) => choice.name)).toContain('hook-model');
    // The model hook only shadows `model`; the profile approver stays in force.
    expect(session.info().approval).toEqual({ mode: 'custom', allowTools: [], denyTools: [] });
  });

  it('reports isNew=false when resuming a session through another kernel on the same store', async () => {
    const store = new MemorySessionStore();
    const first = await boot({ store });
    const created = await first.sessions.create({ cwd: '/w' });
    const id = created.id;

    const isNewValues: boolean[] = [];
    const second = await boot({
      store,
      resolveSessionModels: (args) => {
        isNewValues.push(args.isNew);
        return undefined;
      },
    });

    const { session: resumed } = await second.sessions.resume(id);

    expect(resumed.id).toBe(id);
    expect(isNewValues).toEqual([false]);
  });
});
