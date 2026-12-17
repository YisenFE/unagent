import { HarnessError } from '@unagent/contracts';
import { RpcError, type SetupConfigKind, type SetupCredentialMode, type SetupDraft, type SetupProviderPreset } from '@unagent/protocol';
import { parse } from 'smol-toml';
import { PLACEHOLDER_KEY } from './model-settings.ts';

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const asRecord = (value: unknown): Record<string, unknown> | undefined => (isRecord(value) ? value : undefined);

export const nonEmptyString = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;

export const configError = (message: string): HarnessError => new HarnessError('config_invalid', message);

export const SETUP_PRESETS: Record<Exclude<SetupProviderPreset, 'custom'>, { baseUrl: string; model: string; apiKeyEnv: string }> = {
  deepseek: { baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash', apiKeyEnv: 'DEEPSEEK_API_KEY' },
  openai: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', apiKeyEnv: 'OPENAI_API_KEY' },
};

export const defaultSetupDraft = (): SetupDraft => ({
  provider: 'deepseek',
  baseUrl: SETUP_PRESETS.deepseek.baseUrl,
  model: SETUP_PRESETS.deepseek.model,
  credentialMode: 'inline',
  apiKey: '',
  apiKeyEnv: SETUP_PRESETS.deepseek.apiKeyEnv,
  kind: 'model',
});

export const inferSetupProvider = (baseUrl: string): SetupProviderPreset => {
  const host = baseUrl.toLowerCase();
  if (host.includes('deepseek')) return 'deepseek';
  if (host.includes('openai')) return 'openai';
  return 'custom';
};

/** Older clients omit kind; unknown values are a boundary validation error. */
const parseKind = (value: unknown): SetupConfigKind => {
  if (value === undefined) return 'model';
  if (value === 'model' || value === 'provider') return value;
  throw new RpcError('invalid_params', 'kind must be "model" or "provider"');
};

/** Boundary validation for setup.* params; clients may send unknown/partial fields. */
export const parseSetupDraft = (raw: unknown): SetupDraft => {
  if (!isRecord(raw)) throw new RpcError('invalid_params', 'setup draft must be an object');
  const provider = raw.provider;
  if (provider !== 'deepseek' && provider !== 'openai' && provider !== 'custom') {
    throw new RpcError('invalid_params', 'provider must be "deepseek", "openai", or "custom"');
  }
  const kind = parseKind(raw.kind);
  const credentialMode = raw.credentialMode;
  if (credentialMode !== 'inline' && credentialMode !== 'env') {
    throw new RpcError('invalid_params', 'credentialMode must be "inline" or "env"');
  }
  const baseUrl = nonEmptyString(raw.baseUrl);
  if (baseUrl === undefined) throw new RpcError('invalid_params', 'baseUrl must be a non-empty string');
  const model = nonEmptyString(raw.model);
  if (model === undefined) throw new RpcError('invalid_params', 'model must be a non-empty string');
  const apiKey = typeof raw.apiKey === 'string' ? raw.apiKey : '';
  const apiKeyEnv = typeof raw.apiKeyEnv === 'string' ? raw.apiKeyEnv.trim() : '';
  if (credentialMode === 'env' && apiKeyEnv === '') {
    throw new RpcError('invalid_params', 'apiKeyEnv must be a non-empty environment variable name');
  }
  return { provider, kind, baseUrl, model, credentialMode, apiKey, apiKeyEnv };
};

export const validateEndpoint = (draft: SetupDraft): URL => {
  let url: URL;
  try {
    url = new URL(draft.baseUrl);
  } catch {
    throw configError('base_url must be a valid http(s) URL, for example https://api.deepseek.com');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw configError('base_url must use http or https');
  }
  if (url.hostname === '') throw configError('base_url must include a host');
  return url;
};

export const validateEnvName = (name: string): void => {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
    throw configError(`api_key_env must be a valid environment variable name, got ${name}`);
  }
};

export const parseTomlRoot = (text: string, file: string): Record<string, unknown> => {
  try {
    const parsed = parse(text);
    return asRecord(parsed) ?? {};
  } catch (error) {
    const detail = error instanceof Error ? error.message.split('\n')[0] : String(error);
    throw configError(`${file} contains invalid TOML and cannot be updated safely: ${detail}`);
  }
};

export const tableAt = (root: Record<string, unknown>, ...path: string[]): Record<string, unknown> | undefined => {
  let current: unknown = root;
  for (const key of path) {
    const table = asRecord(current);
    if (table === undefined) return undefined;
    current = table[key];
  }
  return asRecord(current);
};

export const credentialFromTable = (table: Record<string, unknown> | undefined): { inline?: string; env?: string } => {
  if (table === undefined) return {};
  const inline = nonEmptyString(table.api_key);
  const env = nonEmptyString(table.api_key_env);
  return {
    ...(inline === undefined || inline === PLACEHOLDER_KEY ? {} : { inline }),
    ...(env === undefined ? {} : { env }),
  };
};

export const draftFromRawRoot = (root: Record<string, unknown>): SetupDraft => {
  const modelTable = tableAt(root, 'models', 'setup') ?? tableAt(root, 'model');
  const providerTable = tableAt(root, 'providers', 'setup');
  const draft = defaultSetupDraft();
  const setupTable = modelTable ?? providerTable;
  if (setupTable === undefined) return draft;
  draft.kind = providerTable !== undefined && modelTable === undefined ? 'provider' : 'model';
  const baseUrl = nonEmptyString(setupTable.base_url);
  const model =
    nonEmptyString(setupTable.model) ??
    (providerTable !== undefined ? nonEmptyString(tableAt(root, 'selected_model')?.model) : undefined);
  const credentials = credentialFromTable(setupTable);
  if (baseUrl !== undefined) draft.baseUrl = baseUrl;
  if (model !== undefined) draft.model = model;
  draft.provider = inferSetupProvider(draft.baseUrl);
  if (credentials.env !== undefined) {
    draft.credentialMode = 'env' as SetupCredentialMode;
    draft.apiKeyEnv = credentials.env;
  } else if (credentials.inline !== undefined) {
    draft.credentialMode = 'inline' as SetupCredentialMode;
  }
  return draft;
};
