import { deepStrictEqual, strictEqual } from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { readMcpFile, readPackageMcp } from '../src/mcp.ts';

const ENV = { TOKEN: 'secret' };
const read = (value: unknown, env: NodeJS.ProcessEnv = ENV) => readMcpFile(JSON.stringify(value), env);

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('a package\'s .mcp.json', () => {
  it('reads a local server', () => {
    const result = read({ mcpServers: { notes: { command: 'npx', args: ['-y', 'notes-server'], env: { TOKEN: '${TOKEN}' } } } });
    deepStrictEqual(result.servers, [{
      name: 'notes',
      config: { type: 'stdio', command: 'npx', args: ['-y', 'notes-server'], env: { TOKEN: 'secret' } },
    }]);
    deepStrictEqual(result.issues, []);
  });

  it('reads a remote server', () => {
    const result = read({ mcpServers: { figma: { type: 'http', url: 'https://example.test/mcp', headers: { Authorization: 'Bearer ${TOKEN}' } } } });
    deepStrictEqual(result.servers, [{
      name: 'figma',
      config: { type: 'http', url: 'https://example.test/mcp', headers: { Authorization: 'Bearer secret' } },
    }]);
  });

  it('keeps the good entries when one is broken', () => {
    const result = read({ mcpServers: { good: { command: 'ok' }, bad: { args: [] }, 'not a name': { command: 'x' } } });
    strictEqual(result.servers.length, 1);
    strictEqual(result.servers[0]?.name, 'good');
    deepStrictEqual(result.issues.map((issue) => issue.server), ['bad', 'not a name']);
  });

  it('reports a ${VAR} that is not set instead of sending an empty header', () => {
    const result = read({ mcpServers: { figma: { url: 'https://example.test', headers: { Authorization: 'Bearer ${MISSING}' } } } });
    deepStrictEqual(result.servers, []);
    expect(result.issues[0]?.message).toContain('${VAR}');
  });

  it('reports invalid JSON and a missing mcpServers table', () => {
    expect(readMcpFile('{oops', ENV).issues[0]?.message).toContain('not valid JSON');
    deepStrictEqual(readMcpFile('{}', ENV), { servers: [], issues: [] });
    expect(readMcpFile('{"mcpServers": []}', ENV).issues[0]?.message).toContain('must be an object');
  });

  it('reads the file from a package root, and reports none when absent', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'unagent-pkg-'));
    directories.push(dir);
    deepStrictEqual(await readPackageMcp(dir, ENV), { servers: [], issues: [] });
    await writeFile(join(dir, '.mcp.json'), JSON.stringify({ mcpServers: { notes: { command: 'npx' } } }), 'utf8');
    const found = await readPackageMcp(dir, ENV);
    strictEqual(found.servers[0]?.name, 'notes');
  });
});
