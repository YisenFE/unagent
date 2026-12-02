import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  HarnessError, configNumber, configObject, configString, definePlugin, modelNameFor,
  type DiscoveredModel, type JsonValue, type ModelInfo, type ModelSource, type PluginDefinition,
} from '@unagent/contracts';

/** One endpoint the operator listed; its key is inherited by every model it serves. */
export interface HttpProviderConfig {
  name: string;
  baseUrl: string;
  /** The model plugin that serves this endpoint's models, e.g. model-openai-compat. */
  plugin: PluginDefinition<unknown>;
  apiKey?: string;
  apiKeyEnv?: string;
  headers?: Record<string, string>;
  /** Only ids matching one of these globs are kept; without it, experimental and router models are dropped. */
  allow?: string[];
  /** Window for a model the endpoint does not describe. */
  contextWindow: number;
  /** Settings every model of this endpoint shares, e.g. thinking; spread into each model's config. */
  extra?: Record<string, unknown>;
  /** Operator-declared effort ladder used when /models does not advertise `effort.supported_levels`. */
  effortLevels?: readonly string[];
  /** Per-model override of {@link effortLevels}, keyed by the endpoint's own model id. */
  effortLevelsByModel?: Record<string, readonly string[]>;
  /** Path under baseUrl; default "models". */
  path?: string;
}

export interface ModelSourceHttpConfig {
  /** unAgent's home: the discovery cache lives here. */
  home: string;
  providers: HttpProviderConfig[];
  timeoutMs: number;
}

/** One model as the endpoint described it; also what the cache keeps, so it is all JSON. */
type Served = ModelInfo & { id: string; contextWindow: number; description: string };

/** What one provider last served, so an offline start still knows the names. */
interface Cached {
  at: number;
  models: Served[];
}

const TIMEOUT_MS = 5_000;
// A router picks a model for you and experiments move under your feet: both are opt-in via `allow`.
const DENY = [/experimental/i, /^auto_model\//i];

const glob = (pattern: string): RegExp => new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`, 'i');

const allowed = (id: string, allow: readonly string[] | undefined): boolean => {
  if (allow === undefined || allow.length === 0) return !DENY.some((pattern) => pattern.test(id));
  return allow.some((pattern) => glob(pattern).test(id));
};

const text = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined);
const number = (value: unknown): number | undefined => (typeof value === 'number' && Number.isInteger(value) && value >= 1_000 ? value : undefined);

/** One row of `GET /models`, in the shapes the endpoints we know actually return. */
/** The vendor's effort ladder, e.g. DeepSeek's `{ supported_levels: ["low","high","max"] }`. */
const levels = (value: unknown): string[] | undefined => {
  if (typeof value !== 'object' || value === null) return undefined;
  const list = (value as Record<string, unknown>).supported_levels;
  return Array.isArray(list) ? list.filter((item): item is string => typeof item === 'string') : undefined;
};

const strings = (value: unknown): string[] | undefined =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : undefined;

/** The optional half of a row: whatever this endpoint happened to describe. */
const readInfo = (item: Record<string, unknown>): ModelInfo => {
  const displayName = text(item.display_name) ?? text(item.name);
  const ownedBy = text(item.owned_by);
  const maxOutputTokens = number(item.max_output_tokens);
  const inputModalities = strings(item.input_modalities);
  const effortLevels = levels(item.effort);
  return {
    ...(displayName === undefined ? {} : { displayName }),
    ...(ownedBy === undefined ? {} : { ownedBy }),
    ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
    ...(inputModalities === undefined ? {} : { inputModalities }),
    ...(effortLevels === undefined ? {} : { effortLevels }),
  };
};

const readModel = (raw: unknown, provider: HttpProviderConfig): Served | null => {
  if (typeof raw !== 'object' || raw === null) return null;
  const item = raw as Record<string, unknown>;
  const id = text(item.id) ?? text(item.model) ?? text(item.name);
  if (id === undefined) return null;
  return {
    ...readInfo(item),
    id,
    // DeepSeek says context_window, most OpenAI-compatible relays say context_length.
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

const urlFor = (provider: HttpProviderConfig): string =>
  new URL((provider.path ?? 'models').replace(/^\/+/, ''), provider.baseUrl.endsWith('/') ? provider.baseUrl : `${provider.baseUrl}/`).toString();

/** Asks one endpoint what it serves; throws with the endpoint's name in the message. */
const fetchModels = async (provider: HttpProviderConfig, timeoutMs: number): Promise<Cached['models']> => {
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

/** What one endpoint serves now, or what it served the last time it answered. */
const modelsFor = async (provider: HttpProviderConfig, cache: Record<string, Cached>, timeoutMs: number): Promise<{ models: Cached['models']; fresh: boolean }> => {
  try {
    const models = await fetchModels(provider, timeoutMs);
    cache[provider.name] = { at: Date.now(), models };
    return { models, fresh: true };
  } catch {
    // An endpoint that is down is not an error the user must handle: its cache answers.
    return { models: cache[provider.name]?.models ?? [], fresh: false };
  }
};

/**
 * An explicit per-model override wins, then what the endpoint advertised, then the
 * operator's provider-wide ladder for relays that omit the capability entirely.
 */
const effortLevelsOf = (model: Served, provider: HttpProviderConfig): readonly string[] | undefined =>
  provider.effortLevelsByModel?.[model.id] ?? model.effortLevels ?? provider.effortLevels;

/** The directory entries of one endpoint: its plugin, its config, one model id each. */
const toDiscovered = (provider: HttpProviderConfig, models: Cached['models']): DiscoveredModel[] => models.map((model) => ({
  name: modelNameFor(model.id),
  provider: provider.name,
  description: model.description,
  contextWindow: model.contextWindow,
  info: {
    id: model.id,
    ...(model.displayName === undefined ? {} : { displayName: model.displayName }),
    ...(model.ownedBy === undefined ? {} : { ownedBy: model.ownedBy }),
    ...(model.maxOutputTokens === undefined ? {} : { maxOutputTokens: model.maxOutputTokens }),
    ...(model.inputModalities === undefined ? {} : { inputModalities: model.inputModalities }),
    ...(effortLevelsOf(model, provider) === undefined ? {} : { effortLevels: effortLevelsOf(model, provider) }),
  },
  plugin: provider.plugin,
  config: {
    ...(provider.extra ?? {}), baseUrl: provider.baseUrl, model: model.id,
    ...(provider.apiKey === undefined ? {} : { apiKey: provider.apiKey }),
    ...(provider.apiKeyEnv === undefined ? {} : { apiKeyEnv: provider.apiKeyEnv }),
    ...(provider.headers === undefined ? {} : { headers: provider.headers }),
  },
}));

const cacheFile = (home: string): string => join(home, 'model-cache.json');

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
    // A cache that cannot be written costs a fetch next start, nothing more.
  }
};

/**
 * Models from the endpoints the operator listed: `GET <baseUrl>/models` at
 * startup, filtered, cached, and handed to `/model` as ordinary directory
 * entries. A provider that is down, or that answers with something unexpected,
 * falls back to its cache and never stops the daemon from starting.
 */
export const modelSourceHttp = definePlugin<ModelSourceHttpConfig>({
  name: 'model-source-http',
  description: 'Discovers the models each configured endpoint serves, for /model.',
  provides: ['modelSource'],
  resolveConfig(raw) {
    const config = configObject('model-source-http', raw);
    const providers = config.providers;
    if (!Array.isArray(providers)) throw new HarnessError('config_invalid', 'model-source-http: "providers" must be a list');
    return {
      home: configString('model-source-http', config, 'home'),
      providers: providers as HttpProviderConfig[],
      timeoutMs: configNumber('model-source-http', config, 'timeoutMs', TIMEOUT_MS),
    };
  },
  apply(ctx, config) {
    // A key is checked here, synchronously, so a missing one fails startup and names the endpoint.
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
