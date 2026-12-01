import { strictEqual, ok } from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { withRig } from '@unagent/conformance';
import { FakeModel, callTool, eventsOfType, say } from '@unagent/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { mcpClient } from '../src/index.ts';
import { confined, confinementFor } from '../src/sandbox.ts';
import { createMcpHub } from '../src/hub.ts';

const FIXTURE = fileURLToPath(new URL('./fixture-server.mjs', import.meta.url));

/** A local server runs in an OS sandbox; without one the plugin refuses to start it at all. */
const hasSandbox = (): boolean => {
  try {
    confined(process.execPath, [], confinementFor(tmpdir()));
    return true;
  } catch {
    return false;
  }
};

const homes: string[] = [];
const home = async (): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), 'unagent-mcp-stdio-'));
  homes.push(dir);
  return dir;
};
afterEach(async () => {
  await Promise.all(homes.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe.skipIf(!hasSandbox())('mcp-client over stdio', () => {
  it('starts a real server in the OS sandbox, lists its tools and calls one', async () => {
    const hub = createMcpHub({ home: await home(), connectTimeoutMs: 20_000 });
    try {
      await hub.setServers('test', [{
        name: 'local',
        owner: 'test',
        config: { type: 'stdio', command: process.execPath, args: [FIXTURE], env: {} },
      }]);
      const server = hub.servers()[0];
      ok(server !== undefined);
      strictEqual(server.status, 'connected', server.error ?? '');
      strictEqual(server.tools[0]?.name, 'echo');
      const result = await hub.call('local', 'echo', { text: 'over stdio' }, new AbortController().signal);
      ok(result.status === 'ok', JSON.stringify(result));
      strictEqual((result.output as { text: string }).text, 'echo: over stdio');
    } finally {
      await hub.close();
    }
  });

  it('refuses a command that is not on PATH, without hanging', async () => {
    const hub = createMcpHub({ home: await home(), connectTimeoutMs: 5_000 });
    try {
      await hub.setServers('test', [{
        name: 'missing',
        owner: 'test',
        config: { type: 'stdio', command: 'no-such-mcp-server-binary', args: [], env: {} },
      }]);
      const server = hub.servers()[0];
      ok(server !== undefined);
      strictEqual(server.status, 'failed');
      ok((server.error ?? '') !== '');
    } finally {
      await hub.close();
    }
  });

  it('takes the servers from its config, registers their tools, and the model calls one', async () => {
    const model = new FakeModel([callTool('local.echo', { text: 'from the model' }, 'c1'), say('done')]);
    const entry = {
      plugin: mcpClient,
      config: {
        home: await home(),
        connectTimeoutMs: 20_000,
        servers: [{ name: 'local', config: { type: 'stdio', command: process.execPath, args: [FIXTURE], env: {} } }],
      },
    };
    await withRig({ model, plugins: [entry] }, async (rig) => {
      const tools = rig.session.scope.get('tools');
      const started = Date.now();
      while (tools.get('local.echo') === undefined) {
        if (Date.now() - started > 20_000) throw new Error('the MCP server never connected');
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      await rig.session.submit('use the tool', 'test');
      await rig.session.whenIdle();
      ok(model.requests[0]?.tools.some((tool) => tool.name === 'local.echo') === true);
      const result = eventsOfType(rig.session.log.events, 'tool/result')[0]?.result;
      ok(result !== undefined);
      strictEqual(result.status, 'ok');
      const output = result.status === 'ok' ? (result.output as { text: string }) : undefined;
      strictEqual(output?.text, 'echo: from the model');
    });
  });
});

describe.skipIf(hasSandbox())('mcp-client without an OS sandbox', () => {
  it('reports a local server as failed instead of running it unconfined', async () => {
    const hub = createMcpHub({ home: await home(), connectTimeoutMs: 5_000 });
    try {
      await hub.setServers('test', [{
        name: 'local',
        owner: 'test',
        config: { type: 'stdio', command: process.execPath, args: [FIXTURE], env: {} },
      }]);
      strictEqual(hub.servers()[0]?.status, 'failed');
    } finally {
      await hub.close();
    }
  });
});

void expect;
