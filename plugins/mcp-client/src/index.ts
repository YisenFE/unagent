import { resolve } from 'node:path';
import { configObject, configString, definePlugin, type McpServerConfig, type McpServerSpec } from '@unagent/contracts';
import { createMcpCommand } from './command.ts';
import { createMcpHub } from './hub.ts';
import { syncMcpTools } from './tools.ts';

export { CALLBACK_PORT, REDIRECT_URL, StoredOAuth } from './oauth.ts';
export { startLogin } from './login.ts';
export { confinementFor, confined, seatbeltProfile, type Confinement } from './sandbox.ts';
export { createMcpHub, type McpHubOptions } from './hub.ts';
export { createMcpCommand } from './command.ts';
export { mcpToolDefinition, syncMcpTools, type McpToolSync } from './tools.ts';

/** Servers from settings.toml belong to this owner, so one owner's set never disturbs another's. */
export const SETTINGS_OWNER = 'settings';

export interface McpClientConfig {
  /** unAgent's home (~/.unAgent): server credentials and per-server data directories live under it. */
  home: string;
  /** `[mcp.servers.<name>]` from settings.toml; absent means the operator configured none. */
  servers?: { name: string; config: McpServerConfig }[];
  /**
   * Register every server's tools into the plugin's (profile/root) registry.
   * Defaults to true for standalone embedders. The daemon turns this off and
   * syncs tools per session into each session's private tool layer instead.
   */
  syncTools?: boolean;
  /** How long a connection may take before it is reported as failed; default 30 seconds. */
  connectTimeoutMs?: number;
}

/**
 * MCP servers for the daemon: local ones run in the OS sandbox with network,
 * remote ones over Streamable HTTP, with a browser login when the server asks
 * for OAuth. The hub is a service, so every session reaches the same servers,
 * and their tools are registered as `<server>.<tool>` for the model to call.
 */
export const mcpClient = definePlugin<McpClientConfig>({
  name: 'mcp-client',
  description: 'Connects to MCP servers and exposes their tools to the model.',
  provides: ['mcp'],
  inject: ['tools', 'commands'],
  resolveConfig(raw) {
    const config = configObject('mcp-client', raw);
    const servers = config.servers;
    if (servers !== undefined && !Array.isArray(servers)) throw new Error('mcp-client: "servers" must be a list');
    const timeout = config.connectTimeoutMs;
    const syncTools = config.syncTools;
    return {
      home: resolve(configString('mcp-client', config, 'home')),
      ...(servers === undefined ? {} : { servers: servers as { name: string; config: McpServerConfig }[] }),
      ...(syncTools === undefined ? {} : { syncTools: syncTools === true }),
      ...(typeof timeout === 'number' && Number.isInteger(timeout) && timeout > 0 ? { connectTimeoutMs: timeout } : {}),
    };
  },
  apply(ctx, config) {
    const hub = createMcpHub({
      home: config.home,
      ...(config.connectTimeoutMs === undefined ? {} : { connectTimeoutMs: config.connectTimeoutMs }),
    });
    ctx.provide('mcp', hub);
    ctx.effect(() => () => hub.close());
    // The daemon syncs per session; standalone embedders keep the global registry sync.
    if (config.syncTools !== false) {
      const tools = syncMcpTools(hub, ctx.get('tools'));
      ctx.effect(() => tools.dispose);
    }
    ctx.effect(() => ctx.get('commands').register(createMcpCommand(hub)));
    if (config.servers !== undefined && config.servers.length > 0) {
      const specs: McpServerSpec[] = config.servers.map(({ name, config: server }) => ({ name, owner: SETTINGS_OWNER, config: server }));
      // Connections start now and are reported per server through servers(). A server that
      // hangs or fails must never hold up the daemon, so this is not awaited.
      hub.setServers(SETTINGS_OWNER, specs).catch(() => undefined);
    }
  },
});
