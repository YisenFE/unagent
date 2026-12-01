import type { Disposer, JsonValue, McpHub, McpToolInfo, ToolDefinition, ToolRegistry } from '@unagent/contracts';

/**
 * The kernel registry's own rule. A tool whose name falls outside it could
 * never be registered, so the bridge skips it instead of failing the sync.
 */
const TOOL_NAME = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;

/** MCP servers describe their tools at length; the system prompt pays for every character. */
const DESCRIPTION_CHARS = 1024;

const cut = (text: string): string => (text.length <= DESCRIPTION_CHARS ? text : `${text.slice(0, DESCRIPTION_CHARS - 1)}…`);

/**
 * One MCP tool as a kernel tool, addressed as `<server>.<tool>`.
 *
 * MCP lets a server call its own tools read-only, but that claim arrives over
 * the wire from a process we do not control, so it is not trusted: every call
 * is a write as far as approval is concerned.
 */
export const mcpToolDefinition = (hub: McpHub, server: string, info: McpToolInfo): ToolDefinition => ({
  name: `${server}.${info.name}`,
  description: cut(info.description === '' ? `${server}.${info.name} (from MCP server ${server})` : `${info.description} (from MCP server ${server})`),
  input: info.inputSchema,
  annotations: { readOnly: false },
  execute: async (input: JsonValue, ctx) => hub.call(server, info.name, input, ctx.signal),
});

export interface McpToolSync {
  /** Registers, drops and replaces tools so the registry matches the hub right now. */
  sync(): void;
  /** Unregisters everything and stops listening to the hub. */
  dispose(): void;
}

/**
 * Keeps the tool registry in step with the hub: one tool per tool of a
 * connected server, removed when the server drops it or disconnects.
 *
 * Registration is best-effort per tool. A name already taken by one of the
 * profile's own tools is skipped so that one clash cannot hide the rest of a
 * server's tools.
 */
export const syncMcpTools = (hub: McpHub, registry: ToolRegistry): McpToolSync => {
  const registered = new Map<string, { dispose: Disposer; info: McpToolInfo }>();
  let closed = false;

  const sync = (): void => {
    if (closed) return;
    const wanted = new Map<string, { server: string; info: McpToolInfo }>();
    for (const server of hub.servers()) {
      if (server.status !== 'connected') continue;
      for (const info of server.tools) {
        const name = `${server.name}.${info.name}`;
        if (TOOL_NAME.test(name)) wanted.set(name, { server: server.name, info });
      }
    }
    for (const [name, entry] of [...registered]) {
      if (wanted.has(name)) continue;
      entry.dispose();
      registered.delete(name);
    }
    for (const [name, { server, info }] of wanted) {
      const existing = registered.get(name);
      if (existing !== undefined) {
        // The same tool object means the server did not change it; keep the registration.
        if (existing.info === info) continue;
        existing.dispose();
        registered.delete(name);
      }
      try {
        registered.set(name, { dispose: registry.register(mcpToolDefinition(hub, server, info)), info });
      } catch {
        // Taken by another tool; the rest of this server's tools still load.
      }
    }
  };

  const stopListening = hub.onChange(sync);
  sync();
  return {
    sync,
    dispose: () => {
      closed = true;
      stopListening();
      for (const entry of registered.values()) entry.dispose();
      registered.clear();
    },
  };
};
