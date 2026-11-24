import { resolve } from 'node:path';
import { configObject, configString, definePlugin } from '@unagent/contracts';
import { LocalPluginStore } from './store.ts';

export { LocalPluginStore, MAX_SOURCE_CHARS, checkSource, sha256 } from './store.ts';

export interface PluginStoreLocalConfig {
  /** Absolute directory holding `<name>/<version>/`, e.g. ~/.unAgent/plugins. */
  dir: string;
}

/** Keeps model-written plugins on disk; it never runs them. */
export const pluginStoreLocal = definePlugin<PluginStoreLocalConfig>({
  name: 'plugin-store-local',
  description: 'Saves model-written plugins as immutable, hashed versions on disk.',
  provides: ['pluginStore'],
  resolveConfig(raw) {
    const config = configObject('plugin-store-local', raw);
    return { dir: resolve(configString('plugin-store-local', config, 'dir')) };
  },
  apply(ctx, config) {
    ctx.provide('pluginStore', new LocalPluginStore(config.dir));
  },
});
