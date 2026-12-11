import { strictEqual, ok } from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mcpConformance } from '@unagent/conformance';
import { afterEach, describe, expect, it } from 'vitest';
import { reachableSpec, testHub, unreachableSpec } from './support.ts';

const homes: string[] = [];
const home = async (): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), 'unagent-mcp-'));
  homes.push(dir);
  return dir;
};
afterEach(async () => {
  await Promise.all(homes.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

/** The hub never touches the disk when its transport is supplied, so one path serves every case. */
const HOME = join(tmpdir(), 'unagent-mcp-conformance');

describe('mcp-client conforms to mcp@1', () => {
  const cases = mcpConformance({
    hub: () => testHub(HOME),
    reachable: reachableSpec(),
    tool: { name: 'echo', args: { text: 'hi' } },
    unreachable: unreachableSpec(),
  });
  for (const conformanceCase of cases) it(conformanceCase.name, conformanceCase.run);
});

describe('mcp-client hub', () => {
  it('turns a tool result the server marked as an error into an error result', async () => {
    const hub = testHub(await home());
    try {
      await hub.setServers('test', [reachableSpec()]);
      const result = await hub.call('fixture', 'fail', {}, new AbortController().signal);
      strictEqual(result.status, 'error');
      strictEqual(result.status === 'error' ? result.message : '', 'the server said no');
    } finally {
      await hub.close();
    }
  });

  it('reports the text a tool returned', async () => {
    const hub = testHub(await home());
    try {
      await hub.setServers('test', [reachableSpec()]);
      const result = await hub.call('fixture', 'echo', { text: 'hello' }, new AbortController().signal);
      ok(result.status === 'ok');
      strictEqual((result.output as { text: string }).text, 'echo: hello');
    } finally {
      await hub.close();
    }
  });

  it('reconnects a server after its connection was dropped', async () => {
    const hub = testHub(await home());
    try {
      await hub.setServers('test', [reachableSpec()]);
      strictEqual(hub.servers()[0]?.status, 'connected');
      await hub.reconnect('fixture');
      strictEqual(hub.servers()[0]?.status, 'connected');
      const result = await hub.call('fixture', 'echo', { text: 'again' }, new AbortController().signal);
      strictEqual(result.status, 'ok');
    } finally {
      await hub.close();
    }
  });

  it('refuses to log in to a local server', async () => {
    const hub = testHub(await home());
    try {
      await hub.setServers('test', [reachableSpec()]);
      await expect(hub.login('fixture')).rejects.toThrow(/does not log in/);
    } finally {
      await hub.close();
    }
  });

  it('serializes concurrent reconciliations from different owners', async () => {
    const hub = testHub(await home());
    const spec = (owner: string, name: string) => ({
      name,
      owner,
      config: { type: 'stdio' as const, command: 'ignored', args: [], env: {} },
    });
    try {
      await Promise.all([
        hub.setServers('settings', [spec('settings', 'alpha')]),
        hub.setServers('package:x', [spec('package:x', 'beta')]),
      ]);
      const names = hub.servers().map((server) => server.name).sort();
      expect(names).toEqual(['alpha', 'beta']);
    } finally {
      await hub.close();
    }
  });
});
