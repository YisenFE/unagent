import { HarnessError, type McpServerConfig } from '@unagent/contracts';

/** One `[mcp.servers.<name>]` table: a local process or a remote endpoint. */
export interface McpServerEntry {
  name: string;
  config: McpServerConfig;
}

/** The hub addresses a tool as `<server>.<tool>`, so a server name must stay inside that grammar. */
const NAME = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

/** `${VAR}` in a value is replaced from the environment, so a token need not be written into the file. */
const ENV_REF = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g;

const fail = (file: string, message: string): never => {
  throw new HarnessError('config_invalid', `${file}: ${message}`);
};

const table = (file: string, value: unknown, path: string): Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail(file, `[${path}] must be a table`);
  return value as Record<string, unknown>;
};

const expand = (file: string, path: string, value: string, env: NodeJS.ProcessEnv): string =>
  value.replace(ENV_REF, (_match, name: string) => {
    const found = env[name];
    if (found === undefined || found === '') return fail(file, `${path} refers to \${${name}}, which is not set`);
    return found;
  });

const text = (file: string, value: unknown, path: string, env: NodeJS.ProcessEnv): string => {
  if (typeof value !== 'string') fail(file, `${path} must be text`);
  return expand(file, path, value as string, env);
};

const textList = (file: string, value: unknown, path: string, env: NodeJS.ProcessEnv): string[] => {
  if (value === undefined) return [];
  if (!Array.isArray(value)) fail(file, `${path} must be a list of strings`);
  return (value as unknown[]).map((item, index) => text(file, item, `${path}[${index}]`, env));
};

const textTable = (file: string, value: unknown, path: string, env: NodeJS.ProcessEnv): Record<string, string> => {
  if (value === undefined) return {};
  const entries = table(file, value, path);
  return Object.fromEntries(Object.entries(entries).map(([key, item]) => [key, text(file, item, `${path}.${key}`, env)]));
};

/** A misspelled key would otherwise be dropped and the server would start with a setting missing. */
const only = (file: string, entry: Record<string, unknown>, path: string, allowed: readonly string[]): void => {
  const names = new Set(allowed);
  for (const key of Object.keys(entry)) {
    if (!names.has(key)) fail(file, `${path}.${key} is not a setting for this server; use ${allowed.join(', ')}`);
  }
};

const readServer = (file: string, name: string, raw: unknown, env: NodeJS.ProcessEnv): McpServerEntry => {
  const path = `mcp.servers.${name}`;
  if (!NAME.test(name)) fail(file, `${path}: server names use letters, digits, "-" and "_" only`);
  const entry = table(file, raw, path);
  const declared = entry.type;
  if (declared !== undefined && declared !== 'stdio' && declared !== 'http') fail(file, `${path}.type must be "stdio" or "http"`);
  const kind = declared ?? (entry.command !== undefined ? 'stdio' : entry.url !== undefined ? 'http' : undefined);
  if (kind === undefined) fail(file, `${path}: set "command" for a local server or "url" for a remote one`);
  if (kind === 'stdio') {
    if (entry.command === undefined) fail(file, `${path}.command is required for a local server`);
    only(file, entry, path, ['type', 'command', 'args', 'env', 'cwd', 'data_dir']);
    return {
      name,
      config: {
        type: 'stdio',
        command: text(file, entry.command, `${path}.command`, env),
        args: textList(file, entry.args, `${path}.args`, env),
        env: textTable(file, entry.env, `${path}.env`, env),
        ...(entry.cwd === undefined ? {} : { cwd: text(file, entry.cwd, `${path}.cwd`, env) }),
        ...(entry.data_dir === undefined ? {} : { dataDir: text(file, entry.data_dir, `${path}.data_dir`, env) }),
      },
    };
  }
  only(file, entry, path, ['type', 'url', 'headers']);
  if (entry.url === undefined) fail(file, `${path}.url is required for a remote server`);  return {
    name,
    config: {
      type: 'http',
      url: text(file, entry.url, `${path}.url`, env),
      headers: textTable(file, entry.headers, `${path}.headers`, env),
    },
  };
};

/**
 * `[mcp]` of settings.toml: `[mcp.servers.<name>]` tables, one per MCP server.
 * Absent means none. Values expand `${VAR}` from `env`, which is how a server
 * gets a token without the token being written into the file.
 */
export const readMcpServers = (file: string, raw: unknown, env: NodeJS.ProcessEnv): McpServerEntry[] => {
  if (raw === undefined) return [];
  const mcp = table(file, raw, 'mcp');
  for (const key of Object.keys(mcp)) {
    if (key !== 'servers') fail(file, `mcp.${key} is not a setting; declare servers as [mcp.servers.<name>]`);
  }
  const servers = mcp.servers === undefined ? {} : table(file, mcp.servers, 'mcp.servers');
  return Object.entries(servers).map(([name, value]) => readServer(file, name, value, env));
};
