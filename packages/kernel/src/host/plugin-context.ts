import { HarnessError, type Disposer, type PluginContext, type PluginDefinition, type ServiceKey } from '@unagent/contracts';
import type { Scope } from './scope.ts';

export interface PluginRuntime {
  ctx: PluginContext;
  /** Undo every registration this plugin made, newest first. */
  unload(): Promise<void>;
}

export const createPluginRuntime = (scope: Scope, plugin: PluginDefinition<unknown>): PluginRuntime => {
  const disposers: Disposer[] = [];
  const allowed = new Set<ServiceKey>(plugin.provides ?? []);
  const ctx: PluginContext = {
    scope: scope.name,
    provide(key, impl) {
      if (!allowed.has(key)) {
        throw new HarnessError('config_invalid', `plugin ${plugin.name} provides "${key}" without declaring it in provides`);
      }
      disposers.push(scope.provide(key, impl));
    },
    get: (key) => scope.get(key),
    tryGet: (key) => scope.tryGet(key),
    effect(fn) {
      disposers.push(fn());
    },
    hook(name, handler) {
      disposers.push(scope.addHook(`waterfall:${name}`, handler));
    },
    stage(name, handler) {
      disposers.push(scope.addHook(`stage:${name}`, handler));
    },
    on(name, listener) {
      disposers.push(scope.addHook(`emit:${name}`, listener));
    },
  };
  return {
    ctx,
    async unload() {
      const errors: unknown[] = [];
      while (disposers.length > 0) {
        try {
          await disposers.pop()?.();
        } catch (error) {
          errors.push(error);
        }
      }
      if (errors.length > 0) throw new AggregateError(errors, `plugin ${plugin.name} unloaded with errors`);
    },
  };
};
