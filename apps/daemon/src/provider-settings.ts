import { HarnessError, type PluginDefinition } from '@unagent/contracts';

/** One `[providers.<name>]` table: an endpoint and the key every model of it uses. */
export interface ProviderEntry {
  name: string;
  /** A built-in plugin that serves this endpoint's models, e.g. "model-openai-compat". */
  plugin: string;
  /** Built-in discovery plugin; defaults to "model-source-http". */
  source?: string;
  baseUrl: string;
  apiKey?: string;
  apiKeyEnv?: string;
  headers?: Record<string, string>;
  /** Only ids matching these globs reach `/model`; omitted keeps every discovered model. */
  allow?: string[];
  /** Window for a model the endpoint does not describe; the daemon default otherwise. */
  contextWindow?: number;
  /** Thinking-effort levels this endpoint accepts even though /models does not advertise them. */
  effortLevels?: string[];
  /** Per-model override of {@link effortLevels}, keyed by the endpoint's own model id. */
  effortLevelsByModel?: Record<string, string[]>;
  /** Ask `GET /models` at startup and on `/model` refresh; false lists only hand-written entries. */
  discover: boolean;
  /** The rest of the table, camelCased: settings every model of this endpoint shares (thinking, headers…). */
  extra?: Record<string, unknown>;
}

export const DEFAULT_MODEL_PLUGIN = 'model-openai-auto';
const DEFAULT_PLUGIN = DEFAULT_MODEL_PLUGIN;
const NAME = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
const OWN_KEYS = new Set(['plugin', 'source', 'base_url', 'api_key', 'api_key_env', 'headers', 'allow', 'context_window', 'effort_levels', 'effort_levels_by_model', 'discover']);
const camel = (key: string): string => key.replace(/_([a-z])/g, (_match, letter: string) => letter.toUpperCase());

const fail: (file: string, message: string) => never = (file, message) => {
  throw new HarnessError('config_invalid', `${file}: ${message}`);
};

const table = (file: string, value: unknown, path: string): Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail(file, `[${path}] must be a table`);
  return value as Record<string, unknown>;
};

const readStringTable = (file: string, value: unknown, path: string): Record<string, string> | undefined => {
  if (value === undefined) return undefined;
  const out: Record<string, string> = {};
  for (const [key, item] of Object.entries(table(file, value, path))) {
    if (typeof item !== 'string') fail(file, `${path}.${key} must be text`);
    out[key] = item as string;
  }
  return out;
};

const readBaseUrl = (file: string, entry: Record<string, unknown>, path: string): string => {
  const value = entry.base_url;
  if (typeof value !== 'string' || value === '') fail(file, `${path}.base_url must be the endpoint, e.g. "https://api.deepseek.com"`);
  return value as string;
};

const readPluginName = (file: string, entry: Record<string, unknown>, path: string, builtins: Record<string, PluginDefinition<unknown>>): string => {
  const plugin = entry.plugin ?? DEFAULT_PLUGIN;
  if (typeof plugin !== 'string' || builtins[plugin]?.provides?.includes('model') !== true) {
    fail(file, `${path}.plugin: ${JSON.stringify(plugin)} is not a built-in plugin that provides a model`);
  }
  return plugin as string;
};

/** Exactly one of `api_key` / `api_key_env`: a key in the file, or the variable that holds one. */
const readKey = (file: string, entry: Record<string, unknown>, path: string): { apiKey?: string; apiKeyEnv?: string } => {
  if (entry.api_key !== undefined && entry.api_key_env !== undefined) fail(file, `${path}: set api_key or api_key_env, not both`);
  if (entry.api_key !== undefined && typeof entry.api_key !== 'string') fail(file, `${path}.api_key must be text`);
  if (entry.api_key_env !== undefined && (typeof entry.api_key_env !== 'string' || entry.api_key_env === '')) {
    fail(file, `${path}.api_key_env must name an environment variable`);
  }
  return {
    ...(typeof entry.api_key === 'string' ? { apiKey: entry.api_key } : {}),
    ...(typeof entry.api_key_env === 'string' ? { apiKeyEnv: entry.api_key_env } : {}),
  };
};

const readSource = (file: string, entry: Record<string, unknown>, path: string): string | undefined => {
  if (entry.source === undefined) return undefined;
  if (typeof entry.source !== 'string' || entry.source === '') fail(file, `${path}.source must name a built-in model source plugin`);
  return entry.source;
};

const readAllow = (file: string, entry: Record<string, unknown>, path: string): string[] | undefined => {
  const allow = entry.allow;
  if (allow === undefined) return undefined;
  if (!Array.isArray(allow) || allow.some((item) => typeof item !== 'string')) fail(file, `${path}.allow must be a list of globs`);
  return allow as string[];
};

const readStringList = (file: string, value: unknown, path: string, key: string): string[] | undefined => {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || item === '')) fail(file, `${path}.${key} must be a list of non-empty strings`);
  return value as string[];
};

const readLevelsByModel = (file: string, value: unknown, path: string): Record<string, string[]> | undefined => {
  if (value === undefined) return undefined;
  const tableValue = table(file, value, `${path}.effort_levels_by_model`);
  const out: Record<string, string[]> = {};
  for (const [model, levels] of Object.entries(tableValue)) {
    const parsed = readStringList(file, levels, `${path}.effort_levels_by_model`, model);
    if (parsed === undefined) fail(file, `${path}.effort_levels_by_model.${model} must be a list of levels`);
    out[model] = parsed;
  }
  return out;
};

const readWindow = (file: string, entry: Record<string, unknown>, path: string): number | undefined => {
  const window = entry.context_window;
  if (window === undefined) return undefined;
  if (typeof window !== 'number' || !Number.isInteger(window) || window < 1_000) fail(file, `${path}.context_window must be an integer of at least 1000`);
  return window;
};

const readProvider = (file: string, name: string, raw: unknown, builtins: Record<string, PluginDefinition<unknown>>): ProviderEntry => {
  const path = `providers.${name}`;
  if (!NAME.test(name)) fail(file, `[${path}]: provider names use letters, digits, "-" and "_" only`);
  const entry = table(file, raw, path);
  if (entry.discover !== undefined && typeof entry.discover !== 'boolean') fail(file, `${path}.discover must be true or false`);
  // The rest of the table is the model plugin's own config, shared by every model of this endpoint.
  const extra: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(entry)) if (!OWN_KEYS.has(key)) extra[camel(key)] = value;
  const headers = readStringTable(file, entry.headers, `${path}.headers`);
  const window = readWindow(file, entry, path);
  const source = readSource(file, entry, path);
  const allow = readAllow(file, entry, path);
  const effortLevels = readStringList(file, entry.effort_levels, path, 'effort_levels');
  const effortLevelsByModel = readLevelsByModel(file, entry.effort_levels_by_model, path);
  return {
    name,
    plugin: readPluginName(file, entry, path, builtins),
    ...(source === undefined ? {} : { source }),
    baseUrl: readBaseUrl(file, entry, path),
    ...readKey(file, entry, path),
    ...(headers === undefined ? {} : { headers }),
    ...(allow === undefined ? {} : { allow }),
    ...(window === undefined ? {} : { contextWindow: window }),
    ...(effortLevels === undefined ? {} : { effortLevels }),
    ...(effortLevelsByModel === undefined ? {} : { effortLevelsByModel }),
    discover: entry.discover !== false,
    ...(Object.keys(extra).length === 0 ? {} : { extra }),
  };
};

/** `[providers.<name>]` tables; an endpoint without one is simply not configured. */
export const readProviders = (file: string, raw: unknown, builtins: Record<string, PluginDefinition<unknown>>): ProviderEntry[] => {
  if (raw === undefined) return [];
  return Object.entries(table(file, raw, 'providers')).map(([name, entry]) => readProvider(file, name, entry, builtins));
};

/** `[selected_model] provider = "relay"` + `model = "example-pro"`: the model is named by the endpoint. */
export const readSelectedProvider = (file: string, raw: unknown): { provider: string; model: string } | null => {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const entry = raw as Record<string, unknown>;
  if (entry.provider === undefined) return null;
  if (typeof entry.provider !== 'string' || entry.provider === '') fail(file, 'selected_model.provider must name a [providers.<name>] table');
  if (typeof entry.model !== 'string' || entry.model === '') fail(file, 'selected_model.model must be the id the endpoint serves, e.g. "deepseek-flash"');
  if (entry.name !== undefined) fail(file, 'selected_model: set either name (a [models.x] entry) or provider + model, not both');
  return { provider: entry.provider, model: entry.model };
};
