import { configObject, definePlugin, HarnessError, type PluginEntry, type ModelSource } from '@unagent/contracts';
import { loadPlugins, Scope } from '@unagent/kernel';

interface MultiSourceConfig {
  sources: readonly PluginEntry[];
}

/**
 * Runs several discovery plugins in sibling scopes and presents one source to
 * the kernel, whose profile scope accepts only one `modelSource` provider.
 * Each child keeps its own registrations; the parent disposer tears them down
 * with the daemon or the short-lived settings-refresh fork.
 */
export const modelSourceMulti = definePlugin<MultiSourceConfig>({
  name: 'model-source-multi',
  description: 'Combines model catalogs from multiple discovery plugins.',
  provides: ['modelSource'],
  resolveConfig(raw) {
    const config = configObject('model-source-multi', raw);
    if (!Array.isArray(config.sources)) {
      throw new HarnessError('config_invalid', 'model-source-multi: "sources" must be a list');
    }
    return { sources: config.sources as PluginEntry[] };
  },
  async apply(ctx, config) {
    const children = new Scope('model-source-multi');
    const sources: ModelSource[] = [];
    try {
      for (const [index, entry] of config.sources.entries()) {
        const child = children.fork(`source-${index}`);
        await loadPlugins(child, [entry]);
        sources.push(child.get('modelSource'));
      }
    } catch (error) {
      await children.dispose();
      throw error;
    }

    ctx.effect(() => () => children.dispose());
    ctx.provide('modelSource', {
      async list() {
        const lists = await Promise.all(sources.map(async (source) => {
          try {
            return await source.list();
          } catch {
            // Discovery is best-effort: one offline endpoint must not hide the others.
            return [];
          }
        }));
        return lists.flat();
      },
    });
  },
});

/** Keep the original single-source registration unless aggregation is necessary. */
export const combineModelSources = (entries: readonly PluginEntry[]): PluginEntry[] => {
  if (entries.length < 2) return [...entries];
  return [{ plugin: modelSourceMulti, config: { sources: entries } }];
};
