export interface NetworkSettings {
  /** HTTP(S) proxy used by daemon-side model/web/MCP HTTP traffic. */
  proxyUrl?: string;
  /** Hosts that should bypass the proxy. */
  noProxy: string[];
}

export interface ResolvedNetworkProxy extends Omit<NetworkSettings, "proxyUrl"> {
  proxyUrl: string | null;
  source: 'env' | 'settings' | 'none';
}

export const DEFAULT_NO_PROXY = ['localhost', '127.0.0.1', '::1'];

const PROXY_ENV_KEYS = [
  'UNAGENT_PROXY',
  'HTTPS_PROXY',
  'https_proxy',
  'HTTP_PROXY',
  'http_proxy',
  'ALL_PROXY',
  'all_proxy',
] as const;

export const normalizeProxyUrl = (value: unknown): string | null => {
  if (typeof value !== 'string') return null;
  const raw = value.trim();
  if (!raw) return null;
  const hasScheme = /^[a-z][a-z\d+.-]*:\/\//i.test(raw);
  const candidate = hasScheme ? raw : `http://${raw}`;
  const url = new URL(candidate);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`unsupported proxy protocol ${url.protocol}; use an http:// or https:// proxy`);
  }
  return url.toString();
};

const parseNoProxyList = (value: unknown): string[] => {
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === 'string' && item.trim() !== '').map((item) => item.trim());
  }
  if (typeof value === 'string' && value.trim() !== '') {
    return value.split(',').map((item) => item.trim()).filter(Boolean);
  }
  return [];
};

export const resolveNetworkProxy = (
  settings: NetworkSettings | undefined,
  env: NodeJS.ProcessEnv = process.env,
): ResolvedNetworkProxy => {
  const envProxyKey = PROXY_ENV_KEYS.find((key) => typeof env[key] === 'string' && env[key]?.trim() !== '');
  const envProxy = envProxyKey === undefined ? null : normalizeProxyUrl(env[envProxyKey]);
  if (envProxy) {
    return {
      proxyUrl: envProxy,
      source: 'env',
      noProxy: [...new Set([...DEFAULT_NO_PROXY, ...parseNoProxyList(env.NO_PROXY ?? env.no_proxy)])],
    };
  }

  const settingsProxyUrl = settings?.proxyUrl;
  const settingsProxy = settingsProxyUrl ? normalizeProxyUrl(settingsProxyUrl) : null;
  if (settingsProxy) {
    return {
      proxyUrl: settingsProxy,
      source: 'settings',
      noProxy: [...new Set([...DEFAULT_NO_PROXY, ...(settings?.noProxy ?? []), ...parseNoProxyList(env.NO_PROXY ?? env.no_proxy)])],
    };
  }

  return { proxyUrl: null, source: 'none', noProxy: [...DEFAULT_NO_PROXY] };
};
