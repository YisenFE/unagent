import { definePlugin, isHarnessError, type PluginEntry, type ServiceKey, type Services } from '@unagent/contracts';
import { describe, expect, it } from 'vitest';
import { loadPlugins, runWaterfall, Scope } from '../src/index.ts';

const prompt = (text: string): Services['prompt'] => ({ contract: 'prompt@1', build: async () => text });

const plugin = (name: string, options: { inject?: ServiceKey[]; provides?: ServiceKey[]; log?: string[]; fail?: boolean }): PluginEntry => ({
  plugin: definePlugin({
    name,
    inject: options.inject,
    provides: options.provides,
    resolveConfig: () => undefined,
    apply(ctx) {
      options.log?.push(`apply ${name}`);
      ctx.effect(() => () => void options.log?.push(`dispose ${name}`));
      for (const key of options.provides ?? []) if (key === 'prompt') ctx.provide('prompt', prompt(name));
      if (options.fail === true) throw new Error(`${name} failed`);
    },
  }),
});

const errorCode = async (promise: Promise<unknown>): Promise<string | undefined> => {
  try {
    await promise;
    return undefined;
  } catch (error) {
    return isHarnessError(error) ? error.code : String(error);
  }
};

describe('plugin host', () => {
  it('activates in dependency order and disposes in reverse', async () => {
    const log: string[] = [];
    const root = new Scope('root');
    await loadPlugins(root, [plugin('consumer', { inject: ['prompt'], log }), plugin('provider', { provides: ['prompt'], log })]);
    await root.dispose();
    expect(log).toEqual(['apply provider', 'apply consumer', 'dispose consumer', 'dispose provider']);
  });

  it('rejects cycles, missing dependencies and duplicate services before any plugin runs', async () => {
    const log: string[] = [];
    const cycle = [plugin('a', { inject: ['tools'], provides: ['prompt'], log }), plugin('b', { inject: ['prompt'], provides: ['tools'], log })];
    expect(await errorCode(loadPlugins(new Scope('root'), cycle))).toBe('plugin_cycle');
    expect(await errorCode(loadPlugins(new Scope('root'), [plugin('a', { inject: ['model'], log })]))).toBe('plugin_missing_dependency');
    const dup = [plugin('a', { provides: ['prompt'], log }), plugin('b', { provides: ['prompt'], log })];
    expect(await errorCode(loadPlugins(new Scope('root'), dup))).toBe('plugin_duplicate_service');
    expect(log).toEqual([]);
  });

  it('rolls back plugins activated by a failed load', async () => {
    const log: string[] = [];
    const root = new Scope('root');
    const entries = [plugin('ok', { provides: ['prompt'], log }), plugin('broken', { inject: ['prompt'], log, fail: true })];
    expect(await errorCode(loadPlugins(root, entries))).toBe('Error: broken failed');
    expect(log).toEqual(['apply ok', 'apply broken', 'dispose broken', 'dispose ok']);
    expect(root.tryGet('prompt')).toBeUndefined();
  });

  it('lets a child scope shadow a parent service until it is disposed', async () => {
    const root = new Scope('root');
    await loadPlugins(root, [plugin('parent', { provides: ['prompt'] })]);
    const child = root.fork('session');
    await loadPlugins(child, [plugin('child', { provides: ['prompt'] })]);
    expect(await child.get('prompt').build('.')).toBe('child');
    await child.dispose();
    expect(await root.get('prompt').build('.')).toBe('parent');
  });

  it('disposes child scopes before the parent', async () => {
    const log: string[] = [];
    const root = new Scope('root');
    root.defer(() => void log.push('root'));
    root.fork('a').defer(() => void log.push('a'));
    root.fork('b').defer(() => void log.push('b'));
    await root.dispose();
    expect(log).toEqual(['b', 'a', 'root']);
  });

  it('short-circuits a waterfall when a handler skips next', async () => {
    const root = new Scope('root');
    const calls: string[] = [];
    root.addHook('waterfall:tool/execute', async (input: unknown, next: (value: unknown) => Promise<unknown>) => {
      calls.push('outer');
      return next(input);
    });
    root.addHook('waterfall:tool/execute', async () => {
      calls.push('blocker');
      return { status: 'error', code: 'denied', message: 'blocked' };
    });
    const input = {} as Parameters<typeof runWaterfall<'tool/execute'>>[2];
    const result = await runWaterfall(root, 'tool/execute', input, async () => {
      calls.push('final');
      return { status: 'ok', output: null };
    });
    expect(calls).toEqual(['outer', 'blocker']);
    expect(result).toMatchObject({ code: 'denied' });
  });
});
