import { agentCatalog } from './agent-settings.ts';
import { BUILTIN_PLUGINS } from './profile.ts';
import { applyEnvOverrides, loadSettings } from './settings.ts';
import { prepareCatalog, type PreparedCatalog } from '@unagent/kernel';
import type { Scope } from '@unagent/kernel';

interface CacheEntry {
  fingerprint: string;
  catalog: PreparedCatalog;
}

/**
 * Resolves a fresh subagent catalog for a session from the current settings.
 *
 * `prepareCatalog` trial-loads capability plugins, so the result is cached by a
 * fingerprint of the catalog-affecting settings; identical config across
 * sessions reuses one immutable PreparedCatalog (its resolve is stateless and
 * holds no scope). A changed file is prepared again; an invalid edit throws
 * config_invalid so the new session fails closed instead of silently using the
 * old catalog.
 */
export const createSessionCatalogResolver = (settingsFile: string) => {
  let cache: CacheEntry | undefined;

  return async ({ scope }: { scope: Scope }): Promise<PreparedCatalog | undefined> => {
    const loaded = await loadSettings(settingsFile);
    if (loaded.status === 'created') return undefined;
    const settings = applyEnvOverrides(loaded.settings, process.env);
    const dto = agentCatalog(settings, BUILTIN_PLUGINS);
    if (dto === undefined) return undefined;

    const fingerprint = JSON.stringify({
      models: settings.models.map((model) => [model.name, model.plugin, model.config, model.description, model.contextWindow]),
      agents: settings.agents ?? null,
    });
    if (cache !== undefined && cache.fingerprint === fingerprint) return cache.catalog;

    // Trial loads fork from the profile scope (the session scope's parent); the
    // forks are disposed inside prepareCatalog.
    const profileScope = scope.parent ?? scope;
    const catalog = await prepareCatalog(profileScope, dto);
    cache = { fingerprint, catalog };
    return catalog;
  };
};
