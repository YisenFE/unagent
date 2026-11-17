import { HarnessError, type PluginDefinition, type PluginEntry, type ServiceKey } from '@unagent/contracts';
import { createPluginRuntime, type PluginRuntime } from './plugin-context.ts';
import type { Scope } from './scope.ts';

interface Resolved {
  plugin: PluginDefinition<unknown>;
  config: unknown;
}

const resolveAll = (entries: readonly PluginEntry[]): Resolved[] =>
  entries.map(({ plugin, config }) => ({ plugin, config: plugin.resolveConfig(config) }));

const checkDuplicates = (scope: Scope, items: readonly Resolved[]): Map<ServiceKey, Resolved> => {
  const providers = new Map<ServiceKey, Resolved>();
  for (const item of items) {
    for (const key of item.plugin.provides ?? []) {
      const other = providers.get(key);
      if (other !== undefined || scope.ownsService(key)) {
        const by = other?.plugin.name ?? 'an earlier load';
        throw new HarnessError('plugin_duplicate_service', `service "${key}" is provided by both ${by} and ${item.plugin.name} in scope ${scope.name}`);
      }
      providers.set(key, item);
    }
  }
  return providers;
};

/** Topological order by `inject`; rejects cycles and dependencies nobody provides. */
const order = (scope: Scope, items: readonly Resolved[]): Resolved[] => {
  const providers = checkDuplicates(scope, items);
  const sorted: Resolved[] = [];
  const state = new Map<Resolved, 'visiting' | 'done'>();
  const visit = (item: Resolved, path: string[]): void => {
    const mark = state.get(item);
    if (mark === 'done') return;
    if (mark === 'visiting') {
      throw new HarnessError('plugin_cycle', `plugin dependency cycle: ${[...path, item.plugin.name].join(' -> ')}`);
    }
    state.set(item, 'visiting');
    for (const key of item.plugin.inject ?? []) {
      const provider = providers.get(key);
      if (provider !== undefined) visit(provider, [...path, item.plugin.name]);
      else if (scope.tryGet(key) === undefined) {
        throw new HarnessError('plugin_missing_dependency', `plugin ${item.plugin.name} injects "${key}" but nothing provides it`);
      }
    }
    state.set(item, 'done');
    sorted.push(item);
  };
  for (const item of items) visit(item, []);
  return sorted;
};

const activate = async (scope: Scope, item: Resolved): Promise<PluginRuntime> => {
  const runtime = createPluginRuntime(scope, item.plugin);
  try {
    await item.plugin.apply(runtime.ctx, item.config);
    for (const key of item.plugin.provides ?? []) {
      if (!scope.ownsService(key)) {
        throw new HarnessError('service_missing', `plugin ${item.plugin.name} declared "${key}" in provides but did not provide it`);
      }
    }
    return runtime;
  } catch (error) {
    await runtime.unload();
    throw error;
  }
};

/**
 * Loads plugins into `scope`. Config is resolved and the graph is checked
 * before any plugin runs. If one activation fails, plugins activated by this
 * call are unloaded in reverse order and the error is rethrown.
 */
export const loadPlugins = async (scope: Scope, entries: readonly PluginEntry[]): Promise<void> => {
  const ordered = order(scope, resolveAll(entries));
  const active: PluginRuntime[] = [];
  try {
    for (const item of ordered) active.push(await activate(scope, item));
  } catch (error) {
    for (const runtime of active.reverse()) await runtime.unload();
    throw error;
  }
  for (const runtime of active) scope.defer(() => runtime.unload());
};
