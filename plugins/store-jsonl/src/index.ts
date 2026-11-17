import { resolve } from 'node:path';
import { configObject, configString, definePlugin } from '@unagent/contracts';
import { JsonlSessionStore } from './jsonl-store.ts';

export { JsonlSessionStore } from './jsonl-store.ts';
export { parseLog } from './parse.ts';

export interface StoreJsonlConfig {
  /** Absolute directory holding one sub-directory per session. */
  dir: string;
}

export const storeJsonl = definePlugin<StoreJsonlConfig>({
  name: 'store-jsonl',
  provides: ['store'],
  resolveConfig(raw) {
    const config = configObject('store-jsonl', raw);
    return { dir: resolve(configString('store-jsonl', config, 'dir')) };
  },
  apply(ctx, config) {
    ctx.provide('store', new JsonlSessionStore(config.dir));
  },
});
