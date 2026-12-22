import { definePlugin } from '@unagent/contracts';
import { createMemoryCommand } from './command.ts';
import { applySectionOverrides, resolveMemoryLocalConfig, MEMORY_LOCAL_PLUGIN, type MemoryLocalConfig } from './config.ts';
import { MemoryLocalStore } from './memory-local-store.ts';
import { SessionSections } from './section.ts';
import { startMemoryScheduler } from './scheduler.ts';
import { createMemoryTools } from './tools.ts';

export * from './access.ts';
export * from './baseline.ts';
export * from './command-support.ts';
export { createMemoryCommand } from './command.ts';
export {
  MEMORY_LOCAL_PLUGIN,
  MEMORY_MODES,
  resolveMemoryLocalConfig,
  type MemoryLocalConfig,
  type MemoryMode,
} from './config.ts';
export * from './consolidation.ts';
export * from './entry-store.ts';
export * from './extraction.ts';
export * from './job-store.ts';
export * from './memory-local-store.ts';
export * from './note-store.ts';
export * from './project.ts';
export * from './quality.ts';
export * from './proposal-store.ts';
export * from './record-store.ts';
export * from './scheduler.ts';
export * from './search.ts';
export * from './section.ts';
export * from './text-utils.ts';
export * from './tools.ts';
export * from './types.ts';

/**
 * Built-in local Markdown/JSON memory plugin.
 * Daemon profile integration: `{ plugin: memoryLocal, config: { dir: '<dataDir>/memory-local' } }`.
 */
export const memoryLocal = definePlugin<MemoryLocalConfig>({
  name: 'memory-local',
  description: 'Local Markdown memories, proposal inbox, prompt section, session extraction and consolidation.',
  inject: ['tools', 'commands', 'store'],
  resolveConfig: resolveMemoryLocalConfig,
  async apply(ctx, config) {
    const store = await MemoryLocalStore.open(config);
    const sections = new SessionSections();
    const getModel = (): ReturnType<typeof ctx.tryGet<'model'>> => ctx.tryGet('model');
    const toolDeps = { store, config };

    if (config.registerTools) {
      for (const tool of createMemoryTools(toolDeps)) {
        ctx.effect(() => ctx.get('tools').register(tool));
      }
    }

    // Per-session tool registration so a changed `register_tools` applies to new
    // sessions. The daemon keeps global registration off and passes the fresh
    // value via pluginSettings; standalone embedders fall back to the boot config.
    // Tools already inherited from the profile registry are not re-registered.
    ctx.hook('session/ready', async (input, next) => {
      sections.renew(input.sessionId);
      const slice = input.pluginSettings?.[MEMORY_LOCAL_PLUGIN] as { registerTools?: unknown } | undefined;
      const enabled = typeof slice?.registerTools === 'boolean' ? slice.registerTools : config.registerTools;
      if (enabled) {
        for (const tool of createMemoryTools(toolDeps)) {
          if (input.tools.get(tool.name) !== undefined) continue;
          input.tools.register(tool);
        }
      }
      await next(input);
    });

    ctx.effect(() => ctx.get('commands').register(createMemoryCommand({
      store,
      config,
      sessionStore: ctx.get('store'),
      getModel,
      onAdded: (sessionId) => sections.renew(sessionId),
    })));

    ctx.section((input) => {
      const sectionConfig = applySectionOverrides(config, input.session?.settings?.[MEMORY_LOCAL_PLUGIN]);
      return sections.build({ fs: store.fs, entries: store.entries, config: sectionConfig }, input);
    });

    ctx.effect(() => startMemoryScheduler({
      store,
      config,
      sessionStore: ctx.get('store'),
      getModel,
    }));
  },
});

/** Descriptive alias for profiles that prefer a `<name>Plugin` import. */
export const memoryLocalPlugin = memoryLocal;
