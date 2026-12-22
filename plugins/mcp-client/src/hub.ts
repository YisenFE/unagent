import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import {
  MCP_CONTRACTS,
  type JsonSchema,
  type JsonValue,
  type McpHub,
  type McpLogin,
  type McpServerConfig,
  type McpServerInfo,
  type McpServerSpec,
  type McpStatus,
  type McpToolInfo,
  type ToolResult,
} from '@unagent/contracts';
import { startLogin } from './login.ts';
import { StoredOAuth } from './oauth.ts';
import { confined, confinementFor } from './sandbox.ts';

/** The client name and version an MCP server sees in the initialize handshake. */
const CLIENT_INFO = { name: 'unAgent', version: '0.0.0' } as const;
const CONNECT_TIMEOUT_MS = 30_000;

/** A tool name a server may be called by; dots are the address separator in `<server>.<tool>`. */
const SERVER_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

export interface McpHubOptions {
  /** unAgent's home (~/.unAgent): credentials/ and mcp/<server>/ live under it. */
  home: string;
  /**
   * Replaces the transport a server connects over. Tests pass one end of an
   * in-memory pair so a real MCP server runs in the same process.
   */
  openTransport?: (spec: McpServerSpec) => Transport | Promise<Transport>;
  /** How long a connection may take before it is reported as failed; default 30 seconds. */
  connectTimeoutMs?: number;
}

/** One MCP server the hub keeps, with whatever it knows right now. */
interface Server {
  spec: McpServerSpec;
  status: McpStatus;
  error?: string;
  tools: McpToolInfo[];
  client?: Client;
  oauth?: StoredOAuth;
  /** Bumped on every connect and close, so an attempt that lost the race changes nothing. */
  generation: number;
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const closeQuietly = async (client: Client): Promise<void> => {
  try {
    await client.close();
  } catch {
    // The connection is being dropped anyway; the failure is already reported where it happened.
  }
};

/** The same server, unchanged: same kind and same settings, so it is not reconnected. */
const sameConfig = (a: McpServerConfig, b: McpServerConfig): boolean => JSON.stringify(a) === JSON.stringify(b);

const targetOf = (config: McpServerConfig): string =>
  config.type === 'http' ? config.url : [config.command, ...config.args].join(' ');

const toolInfo = (tool: { name: string; description?: string; inputSchema: unknown }): McpToolInfo => ({
  name: tool.name,
  description: tool.description ?? '',
  inputSchema: (tool.inputSchema ?? { type: 'object', properties: {} }) as JsonSchema,
});

type ContentBlock = { type: string } & Record<string, unknown>;

/** MCP content as text: the model reads tool results as text, so media becomes a placeholder. */
const textOf = (blocks: readonly ContentBlock[]): string => blocks.map((block) => {
  if (block.type === 'text' && typeof block.text === 'string') return block.text;
  if ((block.type === 'image' || block.type === 'audio') && typeof block.mimeType === 'string') return `[${block.type} ${block.mimeType}]`;
  if ((block.type === 'resource' || block.type === 'resource_link') && typeof block.uri === 'string') return `[resource ${block.uri}]`;
  return `[${block.type}]`;
}).join('\n');

const toResult = (result: { content: unknown; structuredContent?: unknown; isError?: boolean }): ToolResult => {
  const text = textOf(result.content as unknown as ContentBlock[]);
  if (result.isError === true) return { status: 'error', code: 'failed', message: text === '' ? 'the MCP server reported an error' : text };
  return { status: 'ok', output: (result.structuredContent === undefined ? { text } : { text, structured: result.structuredContent as JsonValue }) };
};

class Hub implements McpHub {
  readonly contract = MCP_CONTRACTS[0];
  private readonly byName = new Map<string, Server>();
  private readonly listeners = new Set<() => void>();
  private readonly home: string;
  private readonly openTransport: ((spec: McpServerSpec) => Transport | Promise<Transport>) | undefined;
  private readonly connectTimeoutMs: number;
  /** Serializes owner reconciliations so concurrent settings/package updates never interleave. */
  private reconcileChain: Promise<void> = Promise.resolve();

  constructor(options: McpHubOptions) {
    this.home = options.home;
    this.openTransport = options.openTransport;
    this.connectTimeoutMs = options.connectTimeoutMs ?? CONNECT_TIMEOUT_MS;
  }

  setServers(owner: string, specs: McpServerSpec[]): Promise<void> {
    const run = this.reconcileChain.then(() => this.applyServers(owner, specs));
    // One failed reconciliation must not poison the chain for later owners.
    this.reconcileChain = run.then(() => undefined, () => undefined);
    return run;
  }

  private async applyServers(owner: string, specs: McpServerSpec[]): Promise<void> {
    const next = this.check(owner, specs);
    const stopping: Promise<void>[] = [];
    for (const [name, server] of [...this.byName]) {
      if (server.spec.owner !== owner || next.has(name)) continue;
      this.byName.delete(name);
      stopping.push(this.stop(server));
    }
    const connecting: Promise<void>[] = [];
    for (const spec of next.values()) {
      const current = this.byName.get(spec.name);
      if (current !== undefined && sameConfig(current.spec.config, spec.config)) continue;
      if (current !== undefined) {
        this.byName.delete(spec.name);
        stopping.push(this.stop(current));
      }
      const server: Server = { spec, status: 'connecting', tools: [], generation: 0 };
      this.byName.set(spec.name, server);
      connecting.push(this.connect(server));
    }
    this.notify();
    await Promise.all(stopping);
    await Promise.all(connecting);
  }

  servers(): McpServerInfo[] {
    return [...this.byName.values()]
      .sort((a, b) => a.spec.name.localeCompare(b.spec.name))
      .map(({ spec, status, error, tools }) => ({
        name: spec.name,
        owner: spec.owner,
        type: spec.config.type,
        target: targetOf(spec.config),
        status,
        ...(error === undefined ? {} : { error }),
        tools: [...tools],
      }));
  }

  async call(name: string, tool: string, args: JsonValue, signal: AbortSignal): Promise<ToolResult> {
    const server = this.byName.get(name);
    if (server === undefined) return { status: 'error', code: 'unknown_tool', message: `there is no MCP server named "${name}"` };
    if (server.client === undefined || server.status !== 'connected') {
      const why = server.error === undefined ? server.status : `${server.status}: ${server.error}`;
      return { status: 'error', code: 'failed', message: `MCP server "${name}" is not connected (${why})` };
    }
    try {
      const result = await server.client.callTool({ name: tool, arguments: args as Record<string, JsonValue> }, undefined, { signal });
      return toResult(result as unknown as { content: unknown; structuredContent?: unknown; isError?: boolean });
    } catch (error) {
      if (error instanceof UnauthorizedError) {
        server.status = 'needs-login';
        server.error = 'the server rejected the stored login';
        this.notify();
        return { status: 'error', code: 'failed', message: `MCP server "${name}" needs a new login` };
      }
      if (signal.aborted) return { status: 'error', code: 'interrupted', message: `the call to ${name}.${tool} was interrupted` };
      return { status: 'error', code: 'failed', message: `${name}.${tool} failed: ${messageOf(error)}` };
    }
  }

  async login(name: string): Promise<McpLogin> {
    const server = this.require(name);
    const config = server.spec.config;
    if (config.type !== 'http') throw new Error(`MCP server "${name}" runs a local command, so it does not log in`);
    const started = await startLogin(this.oauthFor(server, config.url), config.url);
    return { url: started.url, done: started.done.then(() => this.connect(server)) };
  }

  async logout(name: string): Promise<void> {
    const server = this.require(name);
    const config = server.spec.config;
    if (config.type !== 'http') throw new Error(`MCP server "${name}" runs a local command, so it does not log out`);
    await this.stop(server);
    await this.oauthFor(server, config.url).forget();
    server.oauth = undefined;
    server.tools = [];
    server.error = undefined;
    server.status = 'needs-login';
    this.notify();
  }

  async reconnect(name: string): Promise<void> {
    const server = this.require(name);
    await this.stop(server);
    await this.connect(server);
  }

  /** Closes every connection; the plugin calls it when it unloads. */
  async close(): Promise<void> {
    const servers = [...this.byName.values()];
    this.byName.clear();
    await Promise.all(servers.map((server) => this.stop(server)));
    this.notify();
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }

  /** Names are unique across owners and usable in `<server>.<tool>`; checked before anything changes. */
  private check(owner: string, specs: readonly McpServerSpec[]): Map<string, McpServerSpec> {
    const next = new Map<string, McpServerSpec>();
    for (const spec of specs) {
      if (spec.owner !== owner) throw new Error(`MCP server "${spec.name}" belongs to ${spec.owner}, not ${owner}`);
      if (!SERVER_NAME.test(spec.name)) throw new Error(`MCP server name "${spec.name}" may use letters, digits, "-" and "_" only`);
      if (next.has(spec.name)) throw new Error(`MCP server "${spec.name}" is declared twice`);
      const taken = this.byName.get(spec.name);
      if (taken !== undefined && taken.spec.owner !== owner) {
        throw new Error(`MCP server "${spec.name}" is already declared by ${taken.spec.owner}`);
      }
      next.set(spec.name, spec);
    }
    return next;
  }

  private require(name: string): Server {
    const server = this.byName.get(name);
    if (server === undefined) throw new Error(`there is no MCP server named "${name}"`);
    return server;
  }

  private async stop(server: Server): Promise<void> {
    server.generation += 1;
    const client = server.client;
    server.client = undefined;
    if (client !== undefined) await closeQuietly(client);
  }

  private async connect(server: Server): Promise<void> {
    const generation = ++server.generation;
    server.status = 'connecting';
    server.error = undefined;
    server.tools = [];
    this.notify();
    const client = new Client(CLIENT_INFO, { capabilities: {} });
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), this.connectTimeoutMs);
    try {
      await client.connect(await this.transportFor(server), { signal: abort.signal });
      const listed = await client.listTools(undefined, { signal: abort.signal });
      if (generation !== server.generation) {
        await closeQuietly(client);
        return;
      }
      client.setNotificationHandler(ToolListChangedNotificationSchema, () => this.refreshTools(server, client));
      server.client = client;
      server.tools = listed.tools.map(toolInfo);
      server.status = 'connected';
    } catch (error) {
      await closeQuietly(client);
      if (generation !== server.generation) return;
      server.status = error instanceof UnauthorizedError ? 'needs-login' : 'failed';
      server.error = abort.signal.aborted ? `connecting took longer than ${Math.round(this.connectTimeoutMs / 1000)}s` : messageOf(error);
    } finally {
      clearTimeout(timer);
    }
    this.notify();
  }

  private async refreshTools(server: Server, client: Client): Promise<void> {
    try {
      const listed = await client.listTools();
      if (server.client !== client) return;
      server.tools = listed.tools.map(toolInfo);
      this.notify();
    } catch {
      // Keep the tools it had; a broken connection is reported by the next call or reconnect.
    }
  }

  private oauthFor(server: Server, url: string): StoredOAuth {
    const current = server.oauth;
    if (current !== undefined && current.url === url) return current;
    const provider = new StoredOAuth(join(this.home, 'credentials', `mcp-${server.spec.name}.json`), url);
    server.oauth = provider;
    return provider;
  }

  /** A local server runs in the OS sandbox with network; a remote one is reached over Streamable HTTP. */
  private async transportFor(server: Server): Promise<Transport> {
    if (this.openTransport !== undefined) return this.openTransport(server.spec);
    const config = server.spec.config;
    if (config.type === 'http') {
      return new StreamableHTTPClientTransport(new URL(config.url), {
        requestInit: { headers: config.headers },
        authProvider: this.oauthFor(server, config.url),
      });
    }
    const dataDir = config.dataDir ?? join(this.home, 'mcp', server.spec.name);
    await mkdir(dataDir, { recursive: true });
    const { command, args } = confined(config.command, config.args, confinementFor(dataDir));
    const proxyEnv = [
      'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY',
      'http_proxy', 'https_proxy', 'no_proxy',
      'ALL_PROXY', 'all_proxy',
    ].reduce<Record<string, string>>((env, key) => {
      if (process.env[key] !== undefined) env[key] = process.env[key] as string;
      return env;
    }, {});
    return new StdioClientTransport({
      command,
      args,
      env: { PATH: process.env.PATH ?? '', ...proxyEnv, ...config.env },
      cwd: config.cwd ?? dataDir,
      stderr: 'ignore',
    });
  }
}

/** MCP servers one daemon serves every session from; servers are added per owner (a package, a workspace). */
export const createMcpHub = (options: McpHubOptions): McpHub => new Hub(options);
