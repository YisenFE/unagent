import type { ClientAction, CommandDefinition, CommandResult, McpHub, McpServerInfo } from '@unagent/contracts';

const USAGE = 'usage: /mcp [login <server> | logout <server> | reconnect <server> | tools <server>]';

const print = (...lines: string[]): CommandResult => ({ actions: lines.map((text): ClientAction => ({ type: 'print', text })) });

/** One line per server: what it is, whether it is up, and why not. */
const describe = (server: McpServerInfo): string => {
  const tools = server.status === 'connected' ? `, ${server.tools.length} tool${server.tools.length === 1 ? '' : 's'}` : '';
  const error = server.error === undefined ? '' : ` — ${server.error}`;
  return `${server.name} [${server.status}] ${server.type}: ${server.target}${tools}${error}`;
};

/** Opens a login page only over the web; a server cannot make the client launch something else. */
const openable = (url: string): boolean => /^https?:\/\//i.test(url);

const list = (hub: McpHub): CommandResult => {
  const servers = hub.servers();
  if (servers.length === 0) {
    return print(
      'no MCP servers are configured',
      'declare them under [mcp.servers.<name>] in ~/.unAgent/settings.toml',
    );
  }
  return print(...servers.map(describe));
};

/** `login`, `logout`, `reconnect` and `tools` for one server; anything else is a usage error. */
const act = async (hub: McpHub, verb: string, server: string): Promise<CommandResult> => {
  if (verb === 'login') {
    const started = await hub.login(server);
    // The browser comes back whenever the user finishes; the command returns now.
    started.done.catch(() => undefined);
    const actions: ClientAction[] = [{ type: 'print', text: `sign in to ${server}: ${started.url}` }];
    if (openable(started.url)) actions.push({ type: 'open-url', url: started.url });
    return { actions };
  }
  if (verb === 'logout') {
    await hub.logout(server);
    return print(`${server}: logged out`);
  }
  if (verb === 'reconnect') {
    await hub.reconnect(server);
    const now = hub.servers().find((entry) => entry.name === server);
    return print(now === undefined ? `${server}: reconnected` : describe(now));
  }
  if (verb !== 'tools') return print(USAGE);
  const found = hub.servers().find((entry) => entry.name === server);
  if (found === undefined) return print(`there is no MCP server named "${server}"`);
  if (found.tools.length === 0) return print(`${server} offers no tools${found.status === 'connected' ? '' : ` (${found.status})`}`);
  return print(...found.tools.map((tool) => `${server}.${tool.name}${tool.description === '' ? '' : ` — ${tool.description.split('\n')[0]}`}`));
};

/**
 * `/mcp` shows every server the daemon holds and the state of its connection.
 * The hub is a daemon-wide service, so this reads and acts on all sessions'
 * servers rather than the calling session's own.
 */
export const createMcpCommand = (hub: McpHub): CommandDefinition => ({
  name: 'mcp',
  description: 'List MCP servers, sign in to one, reconnect it, or show its tools',
  argumentHint: '[login|logout|reconnect|tools] [server]',
  selection: 'run',
  async run(ctx) {
    const [verb, server, extra] = ctx.args.split(/\s+/).filter((word) => word !== '');
    if (verb === undefined) return list(hub);
    if (server === undefined || extra !== undefined) return print(USAGE);
    try {
      return await act(hub, verb, server);
    } catch (error) {
      return print(error instanceof Error ? error.message : String(error));
    }
  },
});
