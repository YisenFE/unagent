import { deepStrictEqual, ok, strictEqual } from 'node:assert/strict';
import { createToolRegistry } from '@unagent/kernel';
import type { JsonValue, McpHub, McpServerInfo, ToolResult } from '@unagent/contracts';
import { describe, it } from 'vitest';
import { syncMcpTools } from '../src/tools.ts';

interface FakeHub {
  hub: McpHub;
  /** Replaces what the hub reports and notifies listeners, as a connect or tool change would. */
  report(servers: McpServerInfo[]): void;
  calls: { server: string; tool: string; args: JsonValue }[];
}

const fakeHub = (): FakeHub => {
  let servers: McpServerInfo[] = [];
  const listeners = new Set<() => void>();
  const calls: { server: string; tool: string; args: JsonValue }[] = [];
  const hub: McpHub = {
    contract: 'mcp@1',
    setServers: async () => undefined,
    servers: () => servers,
    call: async (server, tool, args): Promise<ToolResult> => {
      calls.push({ server, tool, args });
      return { status: 'ok', output: { text: `${server}.${tool}` } };
    },
    login: async () => ({ url: 'https://example.test/login', done: Promise.resolve() }),
    logout: async () => undefined,
    reconnect: async () => undefined,
    onChange: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    close: async () => undefined,
  };
  return {
    hub,
    calls,
    report(next) {
      servers = next;
      for (const listener of listeners) listener();
    },
  };
};

const server = (overrides: Partial<McpServerInfo> = {}): McpServerInfo => ({
  name: 'fixture',
  owner: 'test',
  type: 'stdio',
  target: 'fixture-server',
  status: 'connected',
  tools: [{ name: 'echo', description: 'Echoes.', inputSchema: { type: 'object' } }],
  ...overrides,
});

describe('mcp tools', () => {
  it('registers a connected server\'s tools as <server>.<tool>', () => {
    const { hub, report } = fakeHub();
    const registry = createToolRegistry();
    const sync = syncMcpTools(hub, registry);
    try {
      report([server()]);
      const tool = registry.get('fixture.echo');
      ok(tool !== undefined);
      strictEqual(tool.annotations.readOnly, false, 'MCP annotations are not trusted');
      deepStrictEqual(tool.input, { type: 'object' });
      ok(tool.description.includes('Echoes.'));
    } finally {
      sync.dispose();
    }
  });

  it('does not register the tools of a server that is not connected', () => {
    const { hub, report } = fakeHub();
    const registry = createToolRegistry();
    const sync = syncMcpTools(hub, registry);
    try {
      report([server({ status: 'failed', error: 'no route' })]);
      strictEqual(registry.get('fixture.echo'), undefined);
      deepStrictEqual(registry.list(), []);
    } finally {
      sync.dispose();
    }
  });

  it('forwards a call to the hub with the tool name and arguments', async () => {
    const { hub, report, calls } = fakeHub();
    const registry = createToolRegistry();
    const sync = syncMcpTools(hub, registry);
    try {
      report([server()]);
      const tool = registry.get('fixture.echo');
      ok(tool !== undefined);
      const result = await tool.execute({ text: 'hi' }, {} as never);
      strictEqual(result.status, 'ok');
      deepStrictEqual(calls, [{ server: 'fixture', tool: 'echo', args: { text: 'hi' } }]);
    } finally {
      sync.dispose();
    }
  });

  it('drops a tool the server no longer offers', () => {
    const { hub, report } = fakeHub();
    const registry = createToolRegistry();
    const sync = syncMcpTools(hub, registry);
    try {
      report([server()]);
      ok(registry.get('fixture.echo') !== undefined);
      report([server({ tools: [] })]);
      strictEqual(registry.get('fixture.echo'), undefined);
    } finally {
      sync.dispose();
    }
  });

  it('drops every tool when the server disconnects', () => {
    const { hub, report } = fakeHub();
    const registry = createToolRegistry();
    const sync = syncMcpTools(hub, registry);
    try {
      report([server()]);
      report([server({ status: 'failed', tools: [] })]);
      strictEqual(registry.get('fixture.echo'), undefined);
    } finally {
      sync.dispose();
    }
  });

  it('keeps the rest of a server\'s tools when one name is already taken', () => {
    const { hub, report } = fakeHub();
    const registry = createToolRegistry();
    registry.register({
      name: 'fixture.echo',
      description: 'already here',
      input: { type: 'object' },
      annotations: {},
      execute: async () => ({ status: 'ok', output: null }),
    });
    const sync = syncMcpTools(hub, registry);
    try {
      report([server({
        tools: [
          { name: 'echo', description: 'Echoes.', inputSchema: { type: 'object' } },
          { name: 'fail', description: 'Fails.', inputSchema: { type: 'object' } },
        ],
      })]);
      strictEqual(registry.get('fixture.fail') !== undefined, true);
      strictEqual(registry.get('fixture.echo')?.description, 'already here');
    } finally {
      sync.dispose();
    }
  });

  it('skips a tool whose name the kernel could not register', () => {
    const { hub, report } = fakeHub();
    const registry = createToolRegistry();
    const sync = syncMcpTools(hub, registry);
    try {
      report([server({ tools: [{ name: 'not a name', description: '', inputSchema: { type: 'object' } }] })]);
      deepStrictEqual(registry.list(), []);
    } finally {
      sync.dispose();
    }
  });

  it('unregisters everything when disposed', () => {
    const { hub, report } = fakeHub();
    const registry = createToolRegistry();
    const sync = syncMcpTools(hub, registry);
    report([server()]);
    sync.dispose();
    deepStrictEqual(registry.list(), []);
    report([server({ name: 'other' })]);
    deepStrictEqual(registry.list(), [], 'a disposed bridge stops listening');
  });

  it('replaces a tool whose schema the server changed', async () => {
    const { hub, report } = fakeHub();
    const registry = createToolRegistry();
    const sync = syncMcpTools(hub, registry);
    try {
      report([server()]);
      const changed = { name: 'echo', description: 'Echoes now differently.', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } };
      report([server({ tools: [changed] })]);
      strictEqual(registry.get('fixture.echo')?.description.includes('differently'), true);
      const tool = registry.get('fixture.echo');
      ok(tool !== undefined);
      strictEqual(await tool.execute({}, {} as never).then((result) => result.status), 'ok');
    } finally {
      sync.dispose();
    }
  });
});
