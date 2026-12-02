import { HarnessError, type DiscoveredModel, type ModelChoice, type ModelDirectory, type ModelInfo, type OpenedModel, type PluginDefinition, type SessionEvent } from '@unagent/contracts';
import { loadPlugins } from '../host/plugin-host.ts';
import type { Scope } from '../host/scope.ts';

/** One model the daemon may run: what the settings file said, plus the plugin that serves it. */
export interface ModelEntrySpec {
  name: string;
  /** The endpoint it belongs to; every model of one endpoint shares it, and its key. */
  provider: string;
  description: string;
  contextWindow: number;
  plugin: PluginDefinition<unknown>;
  config?: unknown;
  info?: ModelInfo;
}

/**
 * Explicit `[models.x]` entries first, then what the endpoints serve. An explicit
 * entry wins a name clash: it is the operator saying which config that name means.
 */
export const mergeModelEntries = (explicit: readonly ModelEntrySpec[], discovered: readonly DiscoveredModel[]): ModelEntrySpec[] => {
  const byName = new Map(discovered.map((model) => [model.name, model]));
  // An entry `[selected_model] provider + model` wrote has no window of its own — the
  // operator never typed one — so the endpoint's answer replaces the placeholder. A
  // hand-written `[models.x]` keeps its `context_window`, which may be a deliberate cap.
  const out = explicit.map((entry) => {
    const served = entry.info?.id === undefined ? undefined : byName.get(entry.name);
    return served === undefined ? entry : { ...entry, contextWindow: served.contextWindow, info: { ...entry.info, ...served.info } };
  });
  const seen = new Set(explicit.map((entry) => entry.name));
  for (const model of discovered) {
    if (seen.has(model.name)) continue;
    seen.add(model.name);
    out.push({
      name: model.name, provider: model.provider, description: model.description,
      contextWindow: model.contextWindow, plugin: model.plugin, config: model.config,
      ...(model.info === undefined ? {} : { info: model.info }),
    });
  }
  return out;
};

const choiceOf = (entry: ModelEntrySpec): ModelChoice => ({
  name: entry.name,
  provider: entry.provider,
  description: entry.description,
  contextWindow: entry.contextWindow,
  ...(entry.info === undefined ? {} : { info: entry.info }),
});

/** Loads one model's plugin in a scope of its own, so its provider lives as long as the directory. */
const openEntry = async (scope: Scope, entry: ModelEntrySpec): Promise<OpenedModel> => {
  const holder = scope.fork(`model/${entry.name}`);
  try {
    await loadPlugins(holder, [{ plugin: entry.plugin, ...(entry.config === undefined ? {} : { config: entry.config }) }]);
    const provider = holder.get('model');
    if (typeof provider.stream !== 'function') {
      throw new HarnessError('contract_violation', `model "${entry.name}": ${entry.plugin.name} did not provide a model`);
    }
    return { choice: choiceOf(entry), provider };
  } catch (error) {
    await holder.dispose();
    throw error;
  }
};

/**
 * The models the daemon may run. A provider is loaded the first time a session
 * asks for it and then shared, because `ModelProvider` is stateless: every
 * request is rebuilt from the session log. `scope` owns the loaded plugins, so
 * disposing it closes them; disposing a failed load lets the next attempt retry.
 */
export const createModelDirectory = (scope: Scope, entries: readonly ModelEntrySpec[]): ModelDirectory => {
  const byName = new Map<string, ModelEntrySpec>();
  for (const entry of entries) {
    if (byName.has(entry.name)) throw new HarnessError('config_invalid', `two models are named "${entry.name}"`);
    byName.set(entry.name, entry);
  }
  const choices = entries.map(choiceOf);
  const opened = new Map<string, Promise<OpenedModel>>();
  return {
    list: () => choices,
    open(name) {
      const entry = byName.get(name);
      if (entry === undefined) {
        const known = choices.map((choice) => choice.name).join(', ');
        throw new HarnessError('model_unknown', `there is no model named "${name}"${known === '' ? '' : `; available: ${known}`}`);
      }
      const existing = opened.get(name);
      if (existing !== undefined) return existing;
      const promise = openEntry(scope, entry);
      opened.set(name, promise);
      promise.catch(() => opened.delete(name));
      return promise;
    },
  };
};

/** The model the session last switched to, from its log; null when it never changed. */
export const latestModel = (events: readonly SessionEvent[]): { model: string } | null => {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event?.type === 'model/changed') return { model: event.model };
  }
  return null;
};
