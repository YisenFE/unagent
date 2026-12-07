import {
  type CommandDefinition,
  type CommandRegistry,
  type Disposer,
  type PluginContext,
  type PromptSection,
  type ServiceKey,
  type ToolDefinition,
  type ToolRegistry,
} from '@unagent/contracts';
import { MemorySessionStore } from '@unagent/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { memoryLocal } from '../src/index.ts';
import { resolveMemoryLocalConfig } from '../src/config.ts';
import { startMemoryScheduler } from '../src/scheduler.ts';
import { MemoryLocalStore } from '../src/memory-local-store.ts';
import { removeDir, tempDir } from './helpers.ts';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map(removeDir));
});

describe('memoryLocal plugin', () => {
  it('registers tools, /memory command and a prompt section without a model', async () => {
    const dir = await tempDir('memory-plugin-');
    dirs.push(dir);
    const config = resolveMemoryLocalConfig({ dir });
    const tools: ToolDefinition[] = [];
    const commands: CommandDefinition[] = [];
    const sections: PromptSection[] = [];
    const disposers: Disposer[] = [];
    const toolRegistry: ToolRegistry = {
      register(tool) { tools.push(tool); return () => undefined; },
      get: (name) => tools.find((tool) => tool.name === name),
      list: () => tools,
    };
    const commandRegistry: CommandRegistry = {
      register(command) { commands.push(command); return () => undefined; },
      get: (name) => commands.find((command) => command.name === name || command.aliases?.includes(name)),
      list: () => commands,
    };
    const sessionStore = new MemorySessionStore();
    const ctx: PluginContext = {
      scope: 'memory-test',
      provide: () => undefined,
      get: ((key: ServiceKey) => {
        if (key === 'tools') return toolRegistry;
        if (key === 'commands') return commandRegistry;
        if (key === 'store') return sessionStore;
        throw new Error(`unexpected service ${key}`);
      }) as PluginContext['get'],
      tryGet: ((key: ServiceKey) => (key === 'model' ? undefined : ctx.get(key))) as PluginContext['tryGet'],
      effect: (factory) => {
        disposers.push(factory());
      },
      hook: () => undefined,
      stage: () => undefined,
      on: () => undefined,
      section: (builder) => sections.push(builder),
    };

    await memoryLocal.apply?.(ctx, config);
    expect(tools.map((tool) => tool.name).sort()).toEqual([
      'memory_forget', 'memory_list', 'memory_note', 'memory_read', 'memory_save', 'memory_search',
    ]);
    expect(commands).toHaveLength(1);
    expect(commands[0]?.name).toBe('memory');
    expect(commands[0]?.aliases).toContain('mem');
    expect(sections).toHaveLength(1);
    const section = await sections[0]?.({ cwd: dir });
    expect(section).toContain('<local-memory>');
    for (const dispose of disposers) await dispose();
  });

  it('exposes the strict config resolver as plugin.resolveConfig', () => {
    const resolved = memoryLocal.resolveConfig({ dir: '/tmp/plugin-memory' });
    expect(resolved.extraction.enabled).toBe(false);
    expect(() => memoryLocal.resolveConfig({})).toThrow();
  });

  it('returns a disposable scheduler only as configured', async () => {
    const dir = await tempDir('memory-scheduler-');
    dirs.push(dir);
    const config = resolveMemoryLocalConfig({ dir, scheduler: { enabled: true, intervalMs: 60_000, runOnStart: false } });
    const store = await MemoryLocalStore.open(config);
    const dispose = startMemoryScheduler({ store, config, sessionStore: new MemorySessionStore() });
    expect(typeof dispose).toBe('function');
    dispose();
    const disabledConfig = resolveMemoryLocalConfig({ dir: `${dir}-off` });
    dirs.push(`${dir}-off`);
    const disabledStore = await MemoryLocalStore.open(disabledConfig);
    const noop = startMemoryScheduler({ store: disabledStore, config: disabledConfig, sessionStore: new MemorySessionStore() });
    noop();
  });
});
