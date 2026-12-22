import { spawn, type ChildProcess } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connectRaw, type RawClient } from './daemon.ts';

const DAEMON = join(import.meta.dirname, '../../apps/daemon/src/main.ts');
const START_TIMEOUT_MS = 15_000;

/** A throwaway user home with its own settings and workspace. Nothing of the real user is read or written. */
export interface Sandbox {
  root: string;
  home: string;
  workspace: string;
  remove(): Promise<void>;
}

export const createSandbox = async (settings: string): Promise<Sandbox> => {
  // Kept short: a Unix socket path is limited to about 100 bytes.
  const root = await mkdtemp(join(tmpdir(), 'ua-e2e-'));
  const home = join(root, 'home');
  const workspace = join(root, 'work');
  await mkdir(home);
  await mkdir(workspace);
  await writeFile(join(home, 'settings.toml'), settings, { mode: 0o600 });
  return { root, home, workspace, remove: () => rm(root, { recursive: true, force: true, maxRetries: 3 }) };
};

export interface DaemonProcess {
  client: RawClient;
  /** Stops the process and waits for it to exit; SIGKILL stands in for a crash. */
  kill(signal: 'SIGTERM' | 'SIGKILL'): Promise<void>;
}

/** Resolves with the socket path the daemon prints once it accepts connections. */
const listening = (child: ChildProcess): Promise<string> =>
  new Promise((resolve, reject) => {
    let output = '';
    const fail = (reason: string): void => reject(new Error(`daemon ${reason}:\n${output}`));
    const timer = setTimeout(() => fail(`did not listen within ${START_TIMEOUT_MS} ms`), START_TIMEOUT_MS);
    const read = (chunk: Buffer): void => {
      output += chunk.toString();
      const socket = /^unagent-daemon listening on (.+) \(build /m.exec(output)?.[1];
      if (socket === undefined) return;
      clearTimeout(timer);
      resolve(socket);
    };
    child.stdout?.on('data', read);
    child.stderr?.on('data', read);
    child.once('exit', (code) => {
      clearTimeout(timer);
      fail(`exited early (${code})`);
    });
  });

/** Starts the real daemon entry point on the sandbox and connects one initialized client. */
export const startDaemonProcess = async (sandbox: Sandbox): Promise<DaemonProcess> => {
  const child = spawn(process.execPath, [DAEMON], {
    cwd: sandbox.workspace,
    // Only what a process needs to run, so host settings and proxies cannot leak in.
    env: { PATH: process.env.PATH, HOME: sandbox.root, TMPDIR: tmpdir(), UNAGENT_HOME: sandbox.home, CODEX_HOME: join(sandbox.root, 'no-codex') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  const kill = async (signal: 'SIGTERM' | 'SIGKILL'): Promise<void> => {
    child.kill(signal);
    await exited;
  };
  try {
    const client = await connectRaw(await listening(child));
    await client.initialize();
    return {
      client,
      kill: async (signal) => {
        client.close();
        await kill(signal);
      },
    };
  } catch (error) {
    await kill('SIGKILL');
    throw error;
  }
};
