import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  HarnessError, configNumber, configObject, configString, definePlugin, modelKeyFor,
  type DiscoveredModel, type JsonValue, type ModelInfo, type ModelSource, type PluginDefinition,
} from '@unagent/contracts';

/** One endpoint: a /models catalog plus the model plugin that runs its choices. */
export interface ReasoningEffortsProviderConfig {
  name: string;
  baseUrl: string;
  plugin: PluginDefinition<unknown>;
  apiKey?: string;
  apiKeyEnv?: string;
  headers?: Record<string, string>;
  allow?: string[];
  contextWindow: number;
  /** Unknown provider keys, including `effortPath` read by this source. */
  extra?: Record<string, unknown>;
  effortLevels?: readonly string[];
  effortLevelsByModel?: Record<string, readonly string[]>;
  path?: string;
}

export interface ModelSourceReasoningEffortsConfig {
  home: string;
  providers: ReasoningEffortsProviderConfig[];
  timeoutMs: number;
}

type Served = ModelInfo & { id: string; contextWindow: number; description: string };

interface Cached {
  at: number;
  models: Served[];
}

const TIMEOUT_MS = 5_000;
const CACHE_FILE = 'model-cache-reasoning-efforts.json';

const glob = (pattern: string): RegExp =>
  new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`, 'i');

const allowed = (id: string, allow: readonly string[] | undefined): boolean =>
  allow === undefined || allow.length === 0 || allow.some((pattern) => glob(pattern).test(id));

const text = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined);
const number = (value: unknown): number | undefined =>
  (typeof value === 'number' && Number.isInteger(value) && value >= 1_000 ? value : undefined);

const strings = (value: unknown): string[] | undefined =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && item !== '') : undefined;

const readPath = (value: unknown, path: string | undefined): unknown => {
  if (path === undefined || path === '') return undefined;
  let current = value;
  for (const part of path.split('.')) {
    if (typeof current !== 'object' || current === null) return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
};

const effortPathOf = (provider: ReasoningEffortsProviderConfig): string | undefined => {
  const value = provider.extra?.effortPath;
  return typeof value === 'string' && value !== '' ? value : undefined;
};

const readInfo = (item: Record<string, unknown>, provider: ReasoningEffortsProviderConfig): ModelInfo => {
  const displayName = text(item.display_name) ?? text(item.name);
  const ownedBy = text(item.owned_by);
  const maxOutputTokens = number(item.max_output_tokens);
  const inputModalities = strings(item.input_modalities);
  const effortLevels = strings(readPath(item, effortPathOf(provider)));
  return {
    ...(displayName === undefined ? {} : { displayName }),
    ...(ownedBy === undefined ? {} : { ownedBy }),
    ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
    ...(inputModalities === undefined ? {} : { inputModalities }),
    ...(effortLevels === undefined ? {} : { effortLevels }),
  };
};

const readModel = (raw: unknown, provider: ReasoningEffortsProviderConfig): Served | null => {
  if (typeof raw !== 'object' || raw === null) return null;
  const item = raw as Record<string, unknown>;
  const id = text(item.id) ?? text(item.model) ?? text(item.name);
  if (id === undefined) return null;
  return {
    ...readInfo(item, provider),
    id,
    contextWindow: number(item.context_window) ?? number(item.context_length) ?? provider.contextWindow,
    description: text(item.description) ?? text(item.display_name) ?? '',
  };
};

const listOf = (body: JsonValue): unknown[] => {
  if (Array.isArray(body)) return body;
  if (typeof body !== 'object' || body === null) return [];
  const record = body as Record<string, unknown>;
  return Array.isArray(record.data) ? record.data : Array.isArray(record.models) ? record.models : [];
};

const urlFor = (provider: ReasoningEffortsProviderConfig): string =>
  new URL((provider.path ?? 'models').replace(/^\/+/, ''), provider.baseUrl.endsWith('/') ? provider.baseUrl : `${provider.baseUrl}/`).toString();

const fetchModels = async (provider: ReasoningEffortsProviderConfig, timeoutMs: number): Promise<Cached['models']> => {
  const headers: Record<string, string> = { accept: 'application/json', ...provider.headers };
  const key = provider.apiKey ?? (provider.apiKeyEnv === undefined ? undefined : process.env[provider.apiKeyEnv]);
  if (key !== undefined) headers.authorization = `Bearer ${key}`;
  const response = await fetch(urlFor(provider), { headers, signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) throw new Error(`${provider.name}: GET ${urlFor(provider)} returned ${response.status}`);
  const body = (await response.json()) as JsonValue;
  const models: Cached['models'] = [];
  for (const raw of listOf(body)) {
    const model = readModel(raw, provider);
    if (model !== null && allowed(model.id, provider.allow)) models.push(model);
  }
  return models;
};

const modelsFor = async (
  provider: ReasoningEffortsProviderConfig,
  cache: Record<string, Cached>,
  timeoutMs: number,
): Promise<{ models: Cached['models']; fresh: boolean }> => {
  try {
    const models = await fetchModels(provider, timeoutMs);
    cache[provider.name] = { at: Date.now(), models };
    return { models, fresh: true };
  } catch {
    return { models: cache[provider.name]?.models ?? [], fresh: false };
  }
};

const effortLevelsOf = (model: Served, provider: ReasoningEffortsProviderConfig): readonly string[] | undefined =>
  provider.effortLevelsByModel?.[model.id] ?? model.effortLevels ?? provider.effortLevels;

const toDiscovered = (provider: ReasoningEffortsProviderConfig, models: Cached['models']): DiscoveredModel[] =>
  models.map((model) => {
    const effortLevels = effortLevelsOf(model, provider);
    const modelExtra = Object.fromEntries(
      Object.entries(provider.extra ?? {}).filter(([key]) => key !== 'effortPath'),
    );
    return {
      name: modelKeyFor(provider.name, model.id),
      provider: provider.name,
      description: model.description,
      contextWindow: model.contextWindow,
      info: {
        id: model.id,
        ...(model.displayName === undefined ? {} : { displayName: model.displayName }),
        ...(model.ownedBy === undefined ? {} : { ownedBy: model.ownedBy }),
        ...(model.maxOutputTokens === undefined ? {} : { maxOutputTokens: model.maxOutputTokens }),
        ...(model.inputModalities === undefined ? {} : { inputModalities: model.inputModalities }),
        ...(effortLevels === undefined ? {} : { effortLevels }),
      },
      plugin: provider.plugin,
      config: {
        ...modelExtra,
        baseUrl: provider.baseUrl,
        model: model.id,
        ...(provider.apiKey === undefined ? {} : { apiKey: provider.apiKey }),
        ...(provider.apiKeyEnv === undefined ? {} : { apiKeyEnv: provider.apiKeyEnv }),
        ...(provider.headers === undefined ? {} : { headers: provider.headers }),
      },
    };
  });

const cacheFile = (home: string): string => join(home, CACHE_FILE);

const readCache = async (home: string): Promise<Record<string, Cached>> => {
  try {
    const parsed = JSON.parse(await readFile(cacheFile(home), 'utf8')) as unknown;
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, Cached>) : {};
  } catch {
    return {};
  }
};

const writeCache = async (home: string, cache: Record<string, Cached>): Promise<void> => {
  try {
    await mkdir(dirname(cacheFile(home)), { recursive: true });
    await writeFile(cacheFile(home), JSON.stringify(cache, null, 2), 'utf8');
  } catch {
    // Discovery is best-effort; a failed cache write only costs a later fetch.
  }
};

/**
 * A /models source for endpoints that advertise their per-model reasoning
 * ladder in a configurable nested JSON field. The provider key `effort_path`
 * (camelCased to `extra.effortPath`) selects that field.
 */
export const modelSourceReasoningEfforts = definePlugin<ModelSourceReasoningEffortsConfig>({
  name: 'model-source-reasoning-efforts',
  description: 'Discovers models and nested per-model reasoning effort metadata.',
  provides: ['modelSource'],
  resolveConfig(raw) {
    const config = configObject('model-source-reasoning-efforts', raw);
    const providers = config.providers;
    if (!Array.isArray(providers)) {
      throw new HarnessError('config_invalid', 'model-source-reasoning-efforts: "providers" must be a list');
    }
    return {
      home: configString('model-source-reasoning-efforts', config, 'home'),
      providers: providers as ReasoningEffortsProviderConfig[],
      timeoutMs: configNumber('model-source-reasoning-efforts', config, 'timeoutMs', TIMEOUT_MS),
    };
  },
  apply(ctx, config) {
    for (const provider of config.providers) {
      if (provider.apiKeyEnv === undefined || provider.apiKey !== undefined) continue;
      const value = process.env[provider.apiKeyEnv];
      if (value === undefined || value === '') {
        throw new HarnessError('config_invalid', `[providers.${provider.name}]: environment variable ${provider.apiKeyEnv} is not set`);
      }
    }
    const source: ModelSource = {
      async list(): Promise<DiscoveredModel[]> {
        const cache = await readCache(config.home);
        const out: DiscoveredModel[] = [];
        let changed = false;
        for (const provider of config.providers) {
          const served = await modelsFor(provider, cache, config.timeoutMs);
          changed = changed || served.fresh;
          out.push(...toDiscovered(provider, served.models));
        }
        if (changed) await writeCache(config.home, cache);
        return out;
      },
    };
    ctx.provide('modelSource', source);
  },
});
