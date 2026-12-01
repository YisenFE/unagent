import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { McpServerConfig } from '@unagent/contracts';

/** One server a package declares, without an owner: the package that loaded it is the owner. */
export interface PackageServer {
  name: string;
  config: McpServerConfig;
}

/** The hub addresses a tool as `<server>.<tool>`, so a server name must stay inside that grammar. */
const NAME = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

/** `${VAR}` in a value is replaced from the environment, as in settings.toml. */
const ENV_REF = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g;

export interface ParseIssue {
  server: string;
  message: string;
}

export interface PackageServers {
  servers: PackageServer[];
  /** Entries that were skipped, so the package panel can say why one did not load. */
  issues: ParseIssue[];
}

const expand = (value: string, env: NodeJS.ProcessEnv): string | null => {
  let missing: string | null = null;
  const out = value.replace(ENV_REF, (_match, name: string) => {
    const found = env[name];
    if (found === undefined || found === '') {
      missing ??= name;
      return '';
    }
    return found;
  });
  return missing === null ? out : null;
};

const text = (value: unknown, env: NodeJS.ProcessEnv): string | null => (typeof value === 'string' ? expand(value, env) : null);

const textList = (value: unknown, env: NodeJS.ProcessEnv): string[] | null => {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return null;
  const out: string[] = [];
  for (const item of value) {
    const read = text(item, env);
    if (read === null) return null;
    out.push(read);
  }
  return out;
};

const textTable = (value: unknown, env: NodeJS.ProcessEnv): Record<string, string> | null => {
  if (value === undefined) return {};
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const out: Record<string, string> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    const read = text(item, env);
    if (read === null) return null;
    out[key] = read;
  }
  return out;
};

const optional = (value: unknown, env: NodeJS.ProcessEnv): string | undefined | null => {
  if (value === undefined) return undefined;
  return text(value, env);
};

/** A local server entry, or why it cannot be used. */
const readStdio = (entry: Record<string, unknown>, env: NodeJS.ProcessEnv): McpServerConfig | string => {
  const command = text(entry.command, env);
  if (command === null) return 'command must be text, and every ${VAR} it uses must be set';
  const args = textList(entry.args, env);
  if (args === null) return 'args must be a list of strings, and every ${VAR} must be set';
  const variables = textTable(entry.env, env);
  if (variables === null) return 'env must be a table of strings, and every ${VAR} must be set';
  const cwd = optional(entry.cwd, env);
  if (cwd === null) return 'cwd must be text, and every ${VAR} it uses must be set';
  const dataDir = optional(entry.data_dir, env);
  if (dataDir === null) return 'data_dir must be text, and every ${VAR} it uses must be set';
  return {
    type: 'stdio', command, args, env: variables,
    ...(cwd === undefined ? {} : { cwd }),
    ...(dataDir === undefined ? {} : { dataDir }),
  };
};

/** A remote server entry, or why it cannot be used. */
const readHttp = (entry: Record<string, unknown>, env: NodeJS.ProcessEnv): McpServerConfig | string => {
  const url = text(entry.url, env);
  if (url === null) return 'url must be text, and every ${VAR} it uses must be set';
  const headers = textTable(entry.headers, env);
  if (headers === null) return 'headers must be a table of strings, and every ${VAR} must be set';
  return { type: 'http', url, headers };
};

/** One `.mcp.json` entry; returns why it cannot be used instead of the server. */
const readServer = (name: string, raw: unknown, env: NodeJS.ProcessEnv): PackageServer | string => {
  if (!NAME.test(name)) return `server names use letters, digits, "-" and "_" only`;
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return 'the entry must be an object';
  const entry = raw as Record<string, unknown>;
  const declared = entry.type;
  if (declared !== undefined && declared !== 'stdio' && declared !== 'http') return 'type must be "stdio" or "http"';
  const kind = declared ?? (entry.command !== undefined ? 'stdio' : entry.url !== undefined ? 'http' : undefined);
  if (kind === undefined) return 'set "command" for a local server or "url" for a remote one';
  const config = kind === 'stdio' ? readStdio(entry, env) : readHttp(entry, env);
  return typeof config === 'string' ? config : { name, config };
};

/**
 * `.mcp.json` of a plugin package, in the same shape Claude Code uses:
 * `{"mcpServers": {"<name>": {"command": …} | {"type": "http", "url": …}}}`.
 * A bad entry is reported and skipped so one mistake cannot hide the rest.
 */
export const readMcpFile = (text: string, env: NodeJS.ProcessEnv): PackageServers => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { servers: [], issues: [{ server: '', message: '.mcp.json is not valid JSON' }] };
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { servers: [], issues: [{ server: '', message: '.mcp.json must be an object' }] };
  }
  const declared = (parsed as { mcpServers?: unknown }).mcpServers;
  if (declared === undefined) return { servers: [], issues: [] };
  if (typeof declared !== 'object' || declared === null || Array.isArray(declared)) {
    return { servers: [], issues: [{ server: '', message: 'mcpServers must be an object' }] };
  }
  const servers: PackageServer[] = [];
  const issues: ParseIssue[] = [];
  for (const [name, raw] of Object.entries(declared as Record<string, unknown>)) {
    const read = readServer(name, raw, env);
    if (typeof read === 'string') issues.push({ server: name, message: read });
    else servers.push(read);
  }
  return { servers, issues };
};

/** Reads a package's `.mcp.json`; a package without one declares no servers. */
export const readPackageMcp = async (root: string, env: NodeJS.ProcessEnv): Promise<PackageServers> => {
  let file: string;
  try {
    file = await readFile(join(root, '.mcp.json'), 'utf8');
  } catch {
    return { servers: [], issues: [] };
  }
  return readMcpFile(file, env);
};
