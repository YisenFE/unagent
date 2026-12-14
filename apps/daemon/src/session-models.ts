import type { DiscoveredModel, ModelDirectory } from '@unagent/contracts';
import { createModelDirectory, loadPlugins, mergeModelEntries, type Scope, type SessionModelResolution } from '@unagent/kernel';
import { applyEnvOverrides, loadSettings, type Settings } from './settings.ts';
import { discoveryPluginEntries, modelEntries } from './profile.ts';
import { selectedModel } from './model-settings.ts';

interface ResolveArgs {
  scope: Scope;
  isNew: boolean;
}

/** Discovery results are reused across sessions for a short window so creating a
 * session never hammers an endpoint or waits on every provider. */
const DISCOVERY_TTL_MS = 60_000;

/**
 * Builds a fresh model source from the current `[providers]` and lists it. The
 * source plugin is stateless beyond its config/cache file, so it runs in a
 * short-lived fork that is disposed immediately. Any failure yields no
 * discovered models (the explicit entries still work).
 */
const discoverFresh = async (profileScope: Scope, dataDir: string, settings: Settings): Promise<DiscoveredModel[]> => {
  const entries = discoveryPluginEntries(dataDir, settings);
  if (entries.length === 0) return [];
  const fork = profileScope.fork('model-discovery');
  try {
    await loadPlugins(fork, entries);
    return await fork.get('modelSource').list();
  } catch {
    return [];
  } finally {
    await fork.dispose();
  }
};

/** Reads and caches provider discovery for the model directory and agent catalog. */
export interface ModelDiscovery {
  readSettings(): Promise<Settings | undefined>;
  /** Lists discovered models, cached for the TTL unless `force`. */
  discover(scope: Scope, force?: boolean): Promise<DiscoveredModel[]>;
}

export const createModelDiscovery = (settingsFile: string, dataDir: string): ModelDiscovery => {
  let cache: { key: string; at: number; models: DiscoveredModel[] } | undefined;
  let inflight: Promise<DiscoveredModel[]> | undefined;

  const readSettings = async (): Promise<Settings | undefined> => {
    const loaded = await loadSettings(settingsFile);
    if (loaded.status === 'created') return undefined;
    return applyEnvOverrides(loaded.settings, process.env);
  };

  const discover = async (scope: Scope, force = false): Promise<DiscoveredModel[]> => {
    const settings = await readSettings();
    if (settings === undefined) return [];
    const key = JSON.stringify(settings.providers ?? []);
    const fresh = cache !== undefined
      && cache.key === key
      && Date.now() - cache.at < DISCOVERY_TTL_MS;
    if (!force && fresh && cache !== undefined) return cache.models;
    if (!force && inflight !== undefined) return inflight;
    const job = discoverFresh(scope.parent ?? scope, dataDir, settings)
      .then((models) => {
        cache = { key, at: Date.now(), models };
        return models;
      })
      .finally(() => {
        inflight = undefined;
      });
    inflight = job;
    return job;
  };

  return { readSettings, discover };
};

/**
 * Builds a fresh model directory for a session from the current settings file,
 * so newly added `[models.*]` entries, `[providers]` discovery endpoints and a
 * changed `[selected_model]` apply to new sessions without a daemon restart.
 * The directory is bound to the session scope; its provider forks are disposed
 * with the session.
 *
 * Only a genuinely new session shadows `model` with the fresh selection. Resume
 * keeps the startup/profile model (the log pins the conversation), and a
 * composition subagent that already owns `model` is left untouched.
 */
export const createSessionModelResolver = (
  settingsFile: string,
  dataDir: string,
  discovery: ModelDiscovery = createModelDiscovery(settingsFile, dataDir),
) => {
  const entriesFor = async (scope: Scope, forceDiscovery = false) => {
    const settings = await discovery.readSettings();
    if (settings === undefined) return undefined;
    const chosen = selectedModel(settings);
    const explicit = modelEntries(settings, chosen.plugin);
    const discovered = await discovery.discover(scope, forceDiscovery);
    return { settings, chosen, entries: mergeModelEntries(explicit, discovered), hasProviders: (settings.providers ?? []).some((p) => p.discover) };
  };

  return async ({ scope, isNew }: ResolveArgs): Promise<SessionModelResolution | undefined> => {
    const built = await entriesFor(scope);
    if (built === undefined) return undefined;
    const { chosen, entries, hasProviders } = built;
    if (entries.length === 0 && !hasProviders) return undefined;

    const directory: ModelDirectory = createModelDirectory(
      scope,
      entries,
      hasProviders
        ? async () => {
            const next = await entriesFor(scope, true);
            return next === undefined ? entries : next.entries;
          }
        : undefined,
    );

    if (isNew && !scope.ownsService('model')) {
      // Fail closed: an invalid fresh selection rejects session creation rather
      // than silently running the startup model.
      const opened = await directory.open(chosen.name);
      scope.provide('model', opened.provider);
    }

    return { directory, defaultModel: chosen.name };
  };
};
