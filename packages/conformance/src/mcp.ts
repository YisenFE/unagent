import { deepStrictEqual, ok, rejects, strictEqual } from 'node:assert/strict';
import type { JsonValue, McpHub, McpServerSpec } from '@unagent/contracts';
import type { ConformanceCase } from './support.ts';

export interface McpConformanceOptions {
  /** A hub whose transports the caller supplies, so no real server is needed. */
  hub(): McpHub;
  /** A server the hub can connect to and that offers at least one tool. */
  reachable: McpServerSpec;
  /** The name of that tool, and arguments that make it succeed. */
  tool: { name: string; args: JsonValue };
  /** A server whose transport fails, so it is reported as `failed` rather than thrown. */
  unreachable: McpServerSpec;
}

/**
 * Cases every mcp@1 implementation must pass. The hub is the daemon's single
 * connection point to MCP servers: sessions reach their tools through it, so a
 * server that misbehaves must never break the daemon or the other servers.
 */
export const mcpConformance = (options: McpConformanceOptions): ConformanceCase[] => {
  const withHub = async (body: (hub: McpHub) => Promise<void>): Promise<void> => {
    const hub = options.hub();
    try {
      await body(hub);
    } finally {
      await hub.close();
    }
  };
  const declaredBy = (owner: string, spec: McpServerSpec = options.reachable): McpServerSpec => ({ ...spec, owner });
  return [
    {
      name: 'connects a reachable server and lists its tools',
      run: () => withHub(async (hub) => {
        await hub.setServers(options.reachable.owner, [options.reachable]);
        const server = hub.servers()[0];
        ok(server !== undefined);
        strictEqual(server.status, 'connected');
        ok(server.tools.length > 0, 'the server lists at least one tool');
        ok(server.tools.every((tool) => typeof tool.name === 'string' && tool.name !== ''));
      }),
    },
    {
      name: 'calls a tool and returns its text',
      run: () => withHub(async (hub) => {
        await hub.setServers(options.reachable.owner, [options.reachable]);
        const result = await hub.call(options.reachable.name, options.tool.name, options.tool.args, new AbortController().signal);
        strictEqual(result.status, 'ok');
        ok(result.status === 'ok' && typeof (result.output as { text?: unknown }).text === 'string');
      }),
    },
    {
      name: 'reports an unknown server as an error instead of throwing',
      run: () => withHub(async (hub) => {
        const result = await hub.call('nothing-here', 'tool', {}, new AbortController().signal);
        strictEqual(result.status, 'error');
        strictEqual(result.status === 'error' ? result.code : '', 'unknown_tool');
      }),
    },
    {
      name: 'reports an unreachable server without failing the call to setServers',
      run: () => withHub(async (hub) => {
        await hub.setServers(options.unreachable.owner, [options.unreachable]);
        const server = hub.servers().find((entry) => entry.name === options.unreachable.name);
        ok(server !== undefined);
        strictEqual(server.status, 'failed');
        ok((server.error ?? '') !== '', 'the failure carries a reason');
      }),
    },
    {
      name: 'keeps one failing server from taking down the others',
      run: () => withHub(async (hub) => {
        const broken: McpServerSpec = { ...options.unreachable, owner: options.reachable.owner };
        await hub.setServers(options.reachable.owner, [broken, options.reachable]);
        const byName = new Map(hub.servers().map((server) => [server.name, server.status]));
        strictEqual(byName.get(broken.name), 'failed');
        strictEqual(byName.get(options.reachable.name), 'connected');
      }),
    },
    {
      name: 'refuses a name another owner already declared',
      run: () => withHub(async (hub) => {
        await hub.setServers('first', [declaredBy('first')]);
        await rejects(hub.setServers('second', [declaredBy('second')]), /already declared/);
        strictEqual(hub.servers().find((server) => server.name === options.reachable.name)?.owner, 'first');
      }),
    },
    {
      name: 'replaces one owner\'s set without touching another\'s',
      run: () => withHub(async (hub) => {
        const second = declaredBy('second', { ...options.reachable, name: `${options.reachable.name}-two` });
        await hub.setServers('first', [declaredBy('first')]);
        await hub.setServers('second', [second]);
        await hub.setServers('first', []);
        deepStrictEqual(hub.servers().map((server) => server.name), [second.name]);
        strictEqual(hub.servers()[0]?.owner, 'second');
      }),
    },
    {
      name: 'closes every connection and forgets the servers',
      run: () => withHub(async (hub) => {
        await hub.setServers(options.reachable.owner, [options.reachable]);
        await hub.close();
        deepStrictEqual(hub.servers(), []);
        const result = await hub.call(options.reachable.name, options.tool.name, {}, new AbortController().signal);
        strictEqual(result.status, 'error');
      }),
    },
  ];
};
