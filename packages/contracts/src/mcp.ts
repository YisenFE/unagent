import type { JsonSchema, JsonValue } from './ids.ts';
import type { ToolResult } from './messages.ts';

export const MCP_CONTRACTS = ['mcp@1'] as const;

/** How to reach one MCP server: a local process over stdio, or a remote Streamable HTTP endpoint. */
export type McpServerConfig =
  | {
    type: 'stdio';
    command: string;
    args: string[];
    /** Exactly the environment the process gets; it never inherits the daemon's (model API keys). */
    env: Record<string, string>;
    cwd?: string;
    /** The only directory besides temp it may write, e.g. the package's data directory. */
    dataDir?: string;
  }
  | { type: 'http'; url: string; headers: Record<string, string> };

export interface McpServerSpec {
  /** Unique across all owners; tools are addressed as `<name>.<tool>`. */
  name: string;
  /** Who declared it, e.g. "package:figma@claude-plugins-official"; setServers replaces an owner's set. */
  owner: string;
  config: McpServerConfig;
}

export type McpStatus = 'connecting' | 'connected' | 'needs-login' | 'failed';

export interface McpToolInfo {
  name: string;
  description: string;
  inputSchema: JsonSchema;
}

export interface McpServerInfo {
  name: string;
  owner: string;
  type: McpServerConfig['type'];
  /** The URL, or the command line, for displays. */
  target: string;
  status: McpStatus;
  error?: string;
  tools: McpToolInfo[];
}

/** Started browser login for a server that needs OAuth: open `url`; `done` settles when the browser comes back. */
export interface McpLogin {
  url: string;
  done: Promise<void>;
}

/** MCP servers the daemon connects to, shared by every session. */
export interface McpHub {
  readonly contract: (typeof MCP_CONTRACTS)[number];
  /** Replaces the servers of one owner: new ones connect, removed ones disconnect, changed ones reconnect. */
  setServers(owner: string, specs: McpServerSpec[]): Promise<void>;
  servers(): McpServerInfo[];
  call(server: string, tool: string, args: JsonValue, signal: AbortSignal): Promise<ToolResult>;
  login(server: string): Promise<McpLogin>;
  logout(server: string): Promise<void>;
  reconnect(server: string): Promise<void>;
  /** Called after any status or tool list change. */
  onChange(listener: () => void): () => void;
  /** Closes every connection; the plugin that provides the hub calls it when it unloads. */
  close(): Promise<void>;
}
