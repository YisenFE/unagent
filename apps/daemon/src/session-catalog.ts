import { agentCatalog } from './agent-settings.ts';
import { BUILTIN_PLUGINS } from './profile.ts';
import { applyEnvOverrides, loadSettings } from './settings.ts';
import type { ModelDiscovery } from './session-models.ts';
import type { DiscoveredModel } from '@unagent/contracts';
import { prepareCatalog, type AgentCatalog, type PreparedCatalog } from '@unagent/kernel';
import type { Scope } from '@unagent/kernel';

interface CacheEntry {
  fingerprint: string;
  catalog: PreparedCatalog;
}

/** Signature of the discovered model set, so a changed endpoint list rebuilds the catalog. */
const discoverySignature = (models: readonly DiscoveredModel[]): string =>
  JSON.stringify(
    models
      .map((model): [string, string, string] => [model.name, model.provider, model.info?.id ?? ''])
      .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)),
  );

/** Explicit entries win a name clash; discovered slugs are appended in order. */
const mergeModels = (
  explicit: AgentCatalog['models'],
  discovered: readonly DiscoveredModel[],
): NonNullable<AgentCatalog['models']> => {
  const merged: NonNullable<AgentCatalog['models']> = [...(explicit ?? [])];
  const seen = new Set(merged.map((model) => model.name));
  for (const model of discovered) {
    if (seen.has(model.name)) continue;
    seen.add(model.name);
    merged.push({
      name: model.name,
      description: model.description || `${model.provider} model`,
      plugin: { plugin: model.plugin, config: model.config },
    });
  }
  return merged;
};

/** Builds the DTO the kernel validates; undefined when nothing is configured/discovered. */
const buildCatalog = (dto: ReturnType<typeof agentCatalog>, discovered: readonly DiscoveredModel[]): AgentCatalog | undefined => {
  const models = mergeModels(dto?.models, discovered);
  const capabilities = dto?.capabilities ?? [];
  const presets = dto?.presets ?? [];
  if (models.length + capabilities.length + presets.length === 0) return undefined;
  return { models, capabilities, presets };
};

/**
 * Resolves a fresh subagent catalog for a session from the current settings.
 *
 * Besides explicit `[models.*]`/`[capabilities]`/`[presets]`, it merges the
 * models provider discovery pulled back (`discover = true`), so every model in
 * the `/model` directory can also back a `start_agent` collaborator. Explicit
 * entries win a name clash; discovery failures degrade to the explicit catalog.
 *
 * `prepareCatalog` trial-loads capability/model plugins, so the result is cached
 * by a fingerprint of the catalog-affecting settings plus the discovery set;
 * identical config reuses one immutable PreparedCatalog. An invalid edit throws
 * `config_invalid` so the new session fails closed instead of silently using the
 * old catalog.
 */
export const createSessionCatalogResolver = (settingsFile: string, discovery?: ModelDiscovery) => {
  let cache: CacheEntry | undefined;

  const readSettings = async () => {
    if (discovery !== undefined) return discovery.readSettings();
    const loaded = await loadSettings(settingsFile);
    if (loaded.status === 'created') return undefined;
    return applyEnvOverrides(loaded.settings, process.env);
  };

  const fingerprintOf = (settings: Awaited<ReturnType<typeof readSettings>>, discovered: readonly DiscoveredModel[]) =>
    JSON.stringify({
      models: (settings?.models ?? []).map((model) => [model.name, model.plugin, model.config, model.description, model.contextWindow]),
      agents: settings?.agents ?? null,
      discovered: discoverySignature(discovered),
    });

  return async ({ scope }: { scope: Scope }): Promise<PreparedCatalog | undefined> => {
    const settings = await readSettings();
    if (settings === undefined) return undefined;
    const dto = agentCatalog(settings, BUILTIN_PLUGINS);
    const discovered: readonly DiscoveredModel[] =
      discovery === undefined ? [] : await discovery.discover(scope).catch(() => []);
    const catalog = buildCatalog(dto, discovered);
    if (catalog === undefined) return undefined;

    const fingerprint = fingerprintOf(settings, discovered);
    if (cache !== undefined && cache.fingerprint === fingerprint) return cache.catalog;

    // Trial loads fork from the profile scope (the session scope's parent); the
    // forks are disposed inside prepareCatalog.
    const profileScope = scope.parent ?? scope;
    const prepared = await prepareCatalog(profileScope, catalog);
    cache = { fingerprint, catalog: prepared };
    return prepared;
  };
};
