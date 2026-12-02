import { spawn, spawnSync } from 'node:child_process';
import { appendFile, mkdtemp, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { canConnect, computeBuildId } from '@unagent/protocol';
import { waitUntil } from '../src/daemon-process.ts';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { connectRaw } from '../../../test/support/daemon.ts';
import { ensureDaemon, probeDaemon, type LaunchResult } from '../src/index.ts';

const REPO = join(import.meta.dirname, '../../..');
const ENTRY = join(REPO, 'apps/daemon/src/main.ts');
const pids = new Set<number>();
const servers: Server[] = [];
let build = '';

beforeAll(async () => {
  build = await computeBuildId(REPO);
});

afterEach(async () => {
  for (const pid of pids) {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      // Already exited.
    }
  }
  pids.clear();
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
  }
  await new Promise((resolve) => setTimeout(resolve, 200));
});

const settingsToml = (baseUrl: string): string =>
  `[model]\nbase_url = "${baseUrl}"\nmodel = "x"\napi_key = "sk-test"\n\n[approval]\nmode = "read-only"\n`;

const tempHome = async (settings: string | null = settingsToml('http://127.0.0.1:9')) => {
  const home = await mkdtemp(join(tmpdir(), 'unagent-launch-'));
  if (settings !== null) await writeFile(join(home, 'settings.toml'), settings, { mode: 0o600 });
  const socketPath = join(home, 'daemon.sock');
  const options = {
    socketPath, logPath: join(home, 'daemon.log'), entry: ENTRY, args: ['--socket', socketPath], env: { ...process.env, UNAGENT_HOME: home }, build,
  };
  return { home, socketPath, options };
};

const track = (result: LaunchResult): LaunchResult => {
  if ((result.status === 'started' || result.status === 'restarted') && result.pid > 0) pids.add(result.pid);
  return result;
};

/** A model endpoint that accepts requests and never answers, so a turn stays running. */
const hangingModel = async (): Promise<string> => {
  const server = createServer(() => undefined);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};

describe('ensureDaemon', () => {
  it('starts the daemon once and reuses it while the build matches', async () => {
    const { options, socketPath } = await tempHome();
    expect(track(await ensureDaemon(options)).status).toBe('started');
    expect(await canConnect(socketPath)).toBe(true);
    expect(await ensureDaemon(options)).toEqual({ status: 'running' });
    const probe = await probeDaemon(socketPath);
    expect(probe.server).toMatchObject({ name: 'unagent-daemon', build, settings: { path: join(options.env.UNAGENT_HOME, 'settings.toml') } });
    probe.close();
  });

  it('restarts a daemon that runs other code', async () => {
    const { options } = await tempHome();
    const first = track(await ensureDaemon(options));
    const second = track(await ensureDaemon({ ...options, build: 'newer-build' }));
    expect(second).toMatchObject({ status: 'restarted', reasons: [expect.stringContaining('older code')] });
    expect(second.status === 'restarted' && first.status === 'started' && second.pid !== first.pid).toBe(true);
  });

  it('does not restart when only per-session agent limits change', async () => {
    const { options, home, socketPath } = await tempHome();
    track(await ensureDaemon(options));
    await appendFile(join(home, 'settings.toml'), '\n[agent]\nmax_script_calls = 3\nscript_hint_after = 2\n');
    await expect(ensureDaemon(options)).resolves.toEqual({ status: 'running' });

    const raw = await connectRaw(socketPath);
    await raw.initialize();
    const created = await raw.client.call('session.create', { cwd: tmpdir() });
    expect(created.events[0]).toMatchObject({
      type: 'session/created',
      runtimeConfig: expect.objectContaining({ maxScriptCalls: 3, scriptHintEvery: 2 }),
    });
    raw.close();
  });

  it('restarts when restart-required settings change', async () => {
    const { options, home } = await tempHome();
    track(await ensureDaemon(options));
    await appendFile(join(home, 'settings.toml'), '\n[agent]\nmax_steps = 9\n');
    expect(track(await ensureDaemon(options))).toMatchObject({ status: 'restarted', reasons: [expect.stringContaining('changed since the daemon started')] });
    expect(await ensureDaemon(options)).toEqual({ status: 'running' });
  });

  it('restarts a daemon from before version checks by signalling its process', async () => {
    const { options, socketPath } = await tempHome();
    const old = spawn(process.execPath, [join(REPO, 'test/support/old-daemon.ts'), socketPath, 'apps/daemon/src/main.ts'], { stdio: 'ignore' });
    if (old.pid !== undefined) pids.add(old.pid);
    expect(await waitUntil(() => canConnect(socketPath), 5_000)).toBe(true);
    const result = track(await ensureDaemon(options));
    expect(result).toMatchObject({ status: 'restarted', reasons: ['the daemon predates version checks'], interrupted: 0 });
    expect(old.exitCode ?? old.signalCode).not.toBeNull();
    const probe = await probeDaemon(socketPath);
    expect(probe.server.build).toBe(build);
    probe.close();
  });

  const busyDaemon = async () => {
    const home = await tempHome(settingsToml(await hangingModel()));
    track(await ensureDaemon(home.options));
    const raw = await connectRaw(home.socketPath);
    await raw.initialize();
    const { sessionId } = await raw.client.call('session.create', { cwd: tmpdir() });
    await raw.client.call('turn.submit', { sessionId, text: 'hi' });
    await raw.waitFor('step/started');
    raw.close();
    return { ...home, sessionId };
  };

  it('waits for running turns, then keeps the old daemon when interrupting is declined', async () => {
    const { options, socketPath } = await busyDaemon();
    const progress: string[] = [];
    const asked: number[] = [];
    const result = await ensureDaemon({
      ...options, build: 'newer-build', busyWaitMs: 300, onProgress: (message) => progress.push(message),
      confirmInterrupt: async (active) => {
        asked.push(active);
        return false;
      },
    });
    expect(result).toMatchObject({ status: 'stale', activeTurns: 1 });
    expect(progress).toEqual([expect.stringContaining('waiting for 1 running turn(s)')]);
    expect(asked).toEqual([1]);
    expect(await canConnect(socketPath)).toBe(true);
  });

  it('keeps an idle daemon when an attached TUI asks the launcher not to restart it', async () => {
    const { options, socketPath } = await tempHome();
    track(await ensureDaemon(options));
    const raw = await connectRaw(socketPath);
    await raw.initialize();
    await raw.client.call('session.create', { cwd: tmpdir() });

    const asked: number[] = [];
    await expect(ensureDaemon({
      ...options,
      build: 'newer-build',
      confirmAttachedClients: async (attachedClients) => {
        asked.push(attachedClients);
        return false;
      },
    })).resolves.toMatchObject({ status: 'stale', activeTurns: 0, attachedClients: 1 });
    expect(asked).toEqual([1]);
    expect(await canConnect(socketPath)).toBe(true);

    const restarted = track(await ensureDaemon({
      ...options,
      build: 'newer-build',
      confirmAttachedClients: async () => true,
    }));
    expect(restarted).toMatchObject({ status: 'restarted' });
    raw.close();
  });

  it('restarts a busy daemon when interrupting is confirmed, and the turn recovers on resume', async () => {
    const { options, socketPath, sessionId } = await busyDaemon();
    const result = track(await ensureDaemon({ ...options, build: 'newer-build', busyWaitMs: 200, confirmInterrupt: async () => true }));
    expect(result).toMatchObject({ status: 'restarted', interrupted: 1 });
    const raw = await connectRaw(socketPath);
    await raw.initialize();
    const resumed = await raw.client.call('session.resume', { sessionId, afterSeq: 0 });
    expect(resumed.events.filter((event) => event.type === 'turn/completed').at(-1)).toMatchObject({ outcome: { status: 'interrupted' } });
    raw.close();
  });

  it('reports the daemon error when settings are missing', async () => {
    const { options, home } = await tempHome(null);
    await expect(ensureDaemon(options)).rejects.toThrow(`created ${join(home, 'settings.toml')}`);
  });

  it('refuses to start a second daemon on a live socket', async () => {
    const { options } = await tempHome();
    track(await ensureDaemon(options));
    const second = spawnSync(process.execPath, [ENTRY, ...options.args], { env: options.env, encoding: 'utf8', timeout: 10_000 });
    expect(second.status).toBe(1);
    expect(second.stderr).toContain('another unagent-daemon is already listening');
  });
});
