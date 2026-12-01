import { HarnessError } from '@unagent/contracts';
import { parse as parseToml } from 'smol-toml';
import { describe, expect, it } from 'vitest';
import { readMcpServers } from '../src/mcp-settings.ts';
import { defaultProfile } from '../src/profile.ts';
import { parseSettings } from '../src/settings.ts';

const ENV = { GH_TOKEN: 'secret-token' };

/** Parses a whole settings file, as the daemon does, and returns just its MCP servers. */
const parse = (text: string, env: NodeJS.ProcessEnv = ENV) =>
  readMcpServers('/s/settings.toml', (parseToml(text) as { mcp?: unknown }).mcp, env);

describe('mcp settings', () => {
  it('reads nothing when there is no [mcp] table', () => {
    expect(parse('')).toEqual([]);
  });

  it('infers a local server from command', () => {
    expect(parse('[mcp.servers.github]\ncommand = "npx"\nargs = ["-y", "server-github"]\n')).toEqual([{
      name: 'github',
      config: { type: 'stdio', command: 'npx', args: ['-y', 'server-github'], env: {} },
    }]);
  });

  it('infers a remote server from url', () => {
    expect(parse('[mcp.servers.remote]\nurl = "https://example.test/mcp"\n')).toEqual([{
      name: 'remote',
      config: { type: 'http', url: 'https://example.test/mcp', headers: {} },
    }]);
  });

  it('takes cwd and data_dir for a local server', () => {
    const [entry] = parse('[mcp.servers.local]\ncommand = "server"\ncwd = "/tmp"\ndata_dir = "/tmp/data"\n');
    expect(entry?.config).toEqual({ type: 'stdio', command: 'server', args: [], env: {}, cwd: '/tmp', dataDir: '/tmp/data' });
  });

  it('expands ${VAR} in args, env and headers', () => {
    const [local] = parse('[mcp.servers.local]\ncommand = "server"\nargs = ["--token", "${GH_TOKEN}"]\n[mcp.servers.local.env]\nTOKEN = "${GH_TOKEN}"\n');
    expect(local?.config).toMatchObject({ args: ['--token', 'secret-token'], env: { TOKEN: 'secret-token' } });
    const [remote] = parse('[mcp.servers.remote]\nurl = "https://example.test/mcp"\n[mcp.servers.remote.headers]\nAuthorization = "Bearer ${GH_TOKEN}"\n');
    expect(remote?.config).toMatchObject({ headers: { Authorization: 'Bearer secret-token' } });
  });

  it('fails when a ${VAR} is not set, naming it', () => {
    expect(() => parse('[mcp.servers.local]\ncommand = "server"\n[mcp.servers.local.env]\nTOKEN = "${MISSING}"\n'))
      .toThrow(/\$\{MISSING\}, which is not set/);
  });

  it('rejects a server with neither command nor url', () => {
    expect(() => parse('[mcp.servers.nothing]\nargs = []\n')).toThrow(/set "command" for a local server or "url" for a remote one/);
  });

  it('rejects a misspelled setting instead of silently dropping it', () => {
    expect(() => parse('[mcp.servers.local]\ncommand = "server"\ncomand = "typo"\n')).toThrow(/mcp\.servers\.local\.comand is not a setting/);
  });

  it('rejects a server name the hub could not address', () => {
    expect(() => parse('[mcp.servers."bad name"]\ncommand = "server"\n')).toThrow(/server names use letters, digits/);
  });

  it('rejects a key other than servers inside [mcp]', () => {
    expect(() => parse('[mcp]\ntimeout = 5\n')).toThrow(/mcp\.timeout is not a setting/);
  });

  it('rejects a type that is neither stdio nor http', () => {
    expect(() => parse('[mcp.servers.local]\ntype = "socket"\ncommand = "server"\n')).toThrow(/"stdio" or "http"/);
  });

  it('requires command when type is stdio even if a url is present', () => {
    expect(() => parse('[mcp.servers.local]\ntype = "stdio"\nurl = "https://example.test"\n')).toThrow(/command is required/);
  });

  it('raises a config error carrying the file name', () => {
    try {
      parse('[mcp.servers.local]\n');
      throw new Error('should have thrown');
    } catch (error) {
      expect(error).toBeInstanceOf(HarnessError);
      expect((error as HarnessError).message.startsWith('/s/settings.toml: ')).toBe(true);
    }
  });

  it('reaches the profile as the mcp-client config', () => {
    const settings = parseSettings(
      '/s/settings.toml',
      '[model]\nbase_url = "https://x"\nmodel = "m"\napi_key = "k"\n[mcp.servers.notes]\ncommand = "npx"\n',
      {},
    );
    const entry = defaultProfile('/home/.unAgent', settings).find((plugin) => plugin.plugin.name === 'mcp-client');
    expect(entry?.config).toMatchObject({
      home: '/home/.unAgent',
      servers: [{ name: 'notes', config: { type: 'stdio', command: 'npx', args: [], env: {} } }],
    });
    // packages-local hands a package's servers to the hub during its own apply, so the hub must exist first.
    const order = defaultProfile('/home/.unAgent', settings).map((plugin) => plugin.plugin.name);
    expect(order.indexOf('mcp-client')).toBeLessThan(order.indexOf('packages-local'));
  });
});
