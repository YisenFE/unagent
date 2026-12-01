import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { McpHub, McpServerSpec } from '@unagent/contracts';
import { createMcpHub } from '../src/hub.ts';

export const TOOLS = [
  {
    name: 'echo',
    description: 'Echoes the text it is given.',
    inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
  },
  {
    name: 'fail',
    description: 'Always reports an error.',
    inputSchema: { type: 'object', properties: {} },
  },
] as const;

/** An MCP server talking over an in-memory pair, so no child process or OS sandbox is involved. */
const servedTransport = async (): Promise<Transport> => {
  const [client, server] = InMemoryTransport.createLinkedPair();
  const mcp = new Server({ name: 'fixture', version: '1.0.0' }, { capabilities: { tools: {} } });
  mcp.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS.map((tool) => ({ ...tool })) }));
  mcp.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;
    if (name === 'fail') return { isError: true, content: [{ type: 'text', text: 'the server said no' }] };
    const text = (args as { text?: unknown } | undefined)?.text;
    return { content: [{ type: 'text', text: `echo: ${String(text ?? '')}` }] };
  });
  await mcp.connect(server);
  return client;
};

/** A transport that cannot connect, for the failure paths. */
const brokenTransport = (): Transport => ({
  start: async () => {
    throw new Error('no route to the server');
  },
  close: async () => undefined,
  send: async () => undefined,
});

export const reachableSpec = (name = 'fixture'): McpServerSpec => ({
  name,
  owner: 'test',
  config: { type: 'stdio', command: 'ignored', args: [], env: {} },
});

export const unreachableSpec = (name = 'broken'): McpServerSpec => ({
  name,
  owner: 'test',
  config: { type: 'stdio', command: 'ignored', args: [], env: {} },
});

/** A hub whose in-memory transports are supplied here; `broken` is the only name that fails. */
export const testHub = (home: string): McpHub => createMcpHub({
  home,
  connectTimeoutMs: 5_000,
  openTransport: (spec) => (spec.name.startsWith('broken') ? brokenTransport() : servedTransport()),
});
