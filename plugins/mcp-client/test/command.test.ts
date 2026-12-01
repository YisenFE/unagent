import { deepStrictEqual, strictEqual } from 'node:assert/strict';
import type { CommandContext, CommandResult, McpHub, McpServerInfo } from '@unagent/contracts';
import { describe, expect, it } from 'vitest';
import { createMcpCommand } from '../src/command.ts';

const server = (overrides: Partial<McpServerInfo> = {}): McpServerInfo => ({
  name: 'github',
  owner: 'settings',
  type: 'stdio',
  target: 'npx server-github',
  status: 'connected',
  tools: [{ name: 'create_issue', description: 'Creates an issue.\nSecond line.', inputSchema: { type: 'object' } }],
  ...overrides,
});

const hub = (overrides: Partial<McpHub> = {}): McpHub => ({
  contract: 'mcp@1',
  setServers: async () => undefined,
  servers: () => [server()],
  call: async () => ({ status: 'ok', output: null }),
  login: async () => ({ url: 'https://example.test/oauth', done: Promise.resolve() }),
  logout: async () => undefined,
  reconnect: async () => undefined,
  onChange: () => () => undefined,
  close: async () => undefined,
  ...overrides,
});

const context = (args: string): CommandContext => ({ sessionId: 's1' as CommandContext['sessionId'], args, session: {} as CommandContext['session'] });

const run = async (args: string, overrides: Partial<McpHub> = {}): Promise<CommandResult> => createMcpCommand(hub(overrides)).run(context(args));

/** All printed text of a result, joined, for readable assertions. */
const printed = (result: CommandResult): string => result.actions.flatMap((action) => (action.type === 'print' ? [action.text] : [])).join('\n');

describe('/mcp', () => {
  it('says how to declare servers when there are none', async () => {
    const result = await run('', { servers: () => [] });
    expect(printed(result)).toContain('no MCP servers are configured');
    expect(printed(result)).toContain('[mcp.servers.<name>]');
  });

  it('lists every server with its state and tool count', async () => {
    const result = await run('');
    const text = printed(result);
    expect(text).toContain('github [connected] stdio: npx server-github, 1 tool');
  });

  it('shows the reason a server failed', async () => {
    const result = await run('', { servers: () => [server({ status: 'failed', error: 'no route', tools: [] })] });
    expect(printed(result)).toContain('github [failed] stdio: npx server-github — no route');
  });

  it('lists a server\'s tools, one line each', async () => {
    const result = await run('tools github');
    deepStrictEqual(result.actions, [{ type: 'print', text: 'github.create_issue — Creates an issue.' }]);
  });

  it('returns an open-url action for a login page', async () => {
    const result = await run('login github');
    deepStrictEqual(result.actions.at(-1), { type: 'open-url', url: 'https://example.test/oauth' });
    expect(printed(result)).toContain('sign in to github');
  });

  it('prints the login url instead of opening a non-web scheme', async () => {
    const result = await run('login github', { login: async () => ({ url: 'file:///etc/passwd', done: Promise.resolve() }) });
    strictEqual(result.actions.some((action) => action.type === 'open-url'), false);
    expect(printed(result)).toContain('file:///etc/passwd');
  });

  it('reports the state after a reconnect', async () => {
    const result = await run('reconnect github');
    expect(printed(result)).toContain('github [connected]');
  });

  it('logs out a server', async () => {
    const result = await run('logout github');
    expect(printed(result)).toBe('github: logged out');
  });

  it('surfaces a hub error as text instead of throwing', async () => {
    const result = await run('login github', { login: async () => { throw new Error('this server does not log in'); } });
    expect(printed(result)).toBe('this server does not log in');
  });

  it('prints the usage for an unknown verb', async () => {
    expect(printed(await run('frobnicate github'))).toContain('usage: /mcp');
  });

  it('prints the usage when the server name is missing', async () => {
    expect(printed(await run('login'))).toContain('usage: /mcp');
  });
});
