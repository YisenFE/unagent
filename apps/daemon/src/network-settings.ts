import { HarnessError } from '@unagent/contracts';
import { parse } from 'smol-toml';
import type { NetworkSettings } from './network-proxy.ts';
export type { NetworkSettings };

const fail = (file: string, message: string): never => {
  throw new HarnessError('config_invalid', `${file}: [network] ${message}`);
};

const readTable = (value: unknown, file: string): Record<string, unknown> => {
  if (value === undefined) return {};
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail(file, 'must be a table');
  return value as Record<string, unknown>;
};

export const DEFAULT_NETWORK_SETTINGS: NetworkSettings = { noProxy: [] };

export const readNetworkSettings = (file: string, raw: unknown): NetworkSettings => {
  const table = readTable(raw, file);
  if (table.proxy_url !== undefined && (typeof table.proxy_url !== 'string' || table.proxy_url.trim() === '')) {
    fail(file, 'proxy_url must be a non-empty string');
  }
  if (table.no_proxy !== undefined && !Array.isArray(table.no_proxy)) {
    fail(file, 'no_proxy must be an array of strings');
  }
  const noProxy = Array.isArray(table.no_proxy)
    ? table.no_proxy.filter((item): item is string => typeof item === 'string' && item.trim() !== '').map((item) => item.trim())
    : [];
  return {
    ...(typeof table.proxy_url === 'string' ? { proxyUrl: table.proxy_url.trim() } : {}),
    noProxy,
  };
};

export const readNetworkSettingsFromToml = async (file: string, readFile: (path: string, encoding: 'utf8') => Promise<string>): Promise<NetworkSettings> => {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { ...DEFAULT_NETWORK_SETTINGS };
    throw error;
  }
  try {
    const parsed = parse(text) as Record<string, unknown>;
    return readNetworkSettings(file, parsed.network);
  } catch (error) {
    if (error instanceof HarnessError) throw error;
    return fail(file, error instanceof Error ? error.message : String(error));
  }
};
