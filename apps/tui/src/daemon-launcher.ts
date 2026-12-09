import { spawn, type ChildProcess } from 'node:child_process';
import { closeSync, openSync } from 'node:fs';
import { mkdir, open, stat } from 'node:fs/promises';
import { dirname } from 'node:path';
import { canConnect } from '@unagent/protocol';
import { probeDaemon, staleReasons, type DaemonProbe } from './daemon-probe.ts';
import { findDaemonPid, sleep, stopDaemonProcess, waitUntil } from './daemon-process.ts';

export interface LaunchOptions {
  socketPath: string;
  /** Daemon stdout/stderr are appended here; the daemon outlives the TUI. */
  logPath: string;
  /** Path of the daemon entry script. */
  entry: string;
  args: readonly string[];
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  /** Build id of this checkout; a running daemon with another build is restarted. */
  build: string;
  /** How long to wait for running turns to finish before asking. Default 15 s. */
  busyWaitMs?: number;
  /** Asked when turns are still running after the wait; true restarts anyway (the turns are interrupted). Default: never. */
  confirmInterrupt?: (activeTurns: number, reasons: string[]) => Promise<boolean>;
  /** Asked when idle TUI connections are attached to the shared daemon. Default: do not restart. */
  confirmAttachedClients?: (attachedClients: number, reasons: string[]) => Promise<boolean>;
  onProgress?: (message: string) => void;
}

export type LaunchResult =
  | { status: 'running' }
  | { status: 'started'; pid: number }
  /** `interrupted` counts turns that were still running and got interrupted by the restart. */
  | { status: 'restarted'; pid: number; reasons: string[]; interrupted: number }
  /** Out of date but left running, because turns or attached clients made the caller decline restart. */
  | { status: 'stale'; reasons: string[]; activeTurns: number; attachedClients: number };

const fileSize = async (path: string): Promise<number> => {
  try {
    return (await stat(path)).size;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0;
    throw error;
  }
};

const readFrom = async (path: string, offset: number): Promise<string> => {
  const handle = await open(path, 'r');
  try {
    const { size } = await handle.stat();
    const buffer = Buffer.alloc(Math.max(0, size - offset));
    await handle.read(buffer, 0, buffer.length, offset);
    return buffer.toString('utf8');
  } finally {
    await handle.close();
  }
};

/**
 * Starts the daemon in the background. When it exits during startup (bad
 * settings, first run), its own error output becomes the rejection message.
 */
const startDaemon = async (options: LaunchOptions): Promise<number> => {
  await mkdir(dirname(options.logPath), { recursive: true, mode: 0o700 });
  const offset = await fileSize(options.logPath);
  const fd = openSync(options.logPath, 'a', 0o600);
  let child: ChildProcess;
  try {
    child = spawn(process.execPath, [options.entry, ...options.args], { detached: true, stdio: ['ignore', fd, fd], env: options.env ?? process.env });
  } finally {
    closeSync(fd);
  }
  let exited: string | undefined;
  child.once('error', (error) => (exited = error.message));
  child.once('exit', (code, signal) => (exited = `exited with ${signal ?? `code ${code}`}`));
  child.unref();
  const timeoutMs = options.timeoutMs ?? 10_000;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await canConnect(options.socketPath)) return child.pid ?? -1;
    if (exited !== undefined) {
      // Another client may have started a daemon at the same moment; use that one.
      if (await canConnect(options.socketPath)) return -1;
      const log = (await readFrom(options.logPath, offset)).trim();
      throw new Error(log === '' ? `unagent-daemon ${exited}` : log);
    }
    await sleep(50);
  }
  throw new Error(`unagent-daemon did not start within ${timeoutMs} ms; see ${options.logPath}`);
};

/** The pid to signal: the one the daemon reports, else the process holding the socket. */
const daemonPid = async (probe: DaemonProbe, socketPath: string): Promise<number | null> => probe.server.pid ?? (await findDaemonPid(socketPath));

type StopPlan = { stop: 'rpc' } | { stop: 'signal'; interrupted: number } | { stop: 'keep'; activeTurns: number; attachedClients: number };

/** Sends the idle shutdown request, asking first when live clients are attached. */
const tryConfirmedIdleShutdown = async (
  probe: DaemonProbe,
  activeTurns: number,
  attachedClients: number,
  reasons: string[],
  options: LaunchOptions,
): Promise<StopPlan | null> => {
  if (attachedClients > 0) {
    const allowed = await (options.confirmAttachedClients?.(attachedClients, reasons) ?? Promise.resolve(false));
    if (!allowed) return { stop: 'keep', activeTurns, attachedClients };
    if (await probe.shutdown(reasons.join('; '), true)) return { stop: 'rpc' };
    return null;
  }
  return (await probe.shutdown(reasons.join('; '))) ? { stop: 'rpc' } : null;
};

/** Idle-daemon path: never kick live session views without an explicit confirmation. */
const planIdleStop = async (
  probe: DaemonProbe,
  activeTurns: number,
  attachedClients: number,
  reasons: string[],
  options: LaunchOptions,
): Promise<StopPlan> => {
  const stopped = await tryConfirmedIdleShutdown(probe, activeTurns, attachedClients, reasons, options);
  if (stopped !== null) return stopped;
  // The daemon may have become busy between status and shutdown; wait through the busy path.
  return planBusyStop(probe, Math.max(1, activeTurns), reasons, options, attachedClients);
};

/** Waits for running turns to finish; asks before interrupting the ones still running afterwards. */
const planBusyStop = async (
  probe: DaemonProbe,
  activeTurns: number,
  reasons: string[],
  options: LaunchOptions,
  initialAttachedClients = probe.attachedClients ?? 0,
): Promise<StopPlan> => {
  options.onProgress?.(`waiting for ${activeTurns} running turn(s) to finish before restarting the daemon…`);
  let active = activeTurns;
  let attachedClients = initialAttachedClients;
  const finished = await waitUntil(async () => {
    const status = await probe.currentStatus();
    active = status?.activeTurns ?? 0;
    attachedClients = status?.attachedClients ?? attachedClients;
    return active === 0;
  }, options.busyWaitMs ?? 15_000);
  if (finished) {
    const stopped = await tryConfirmedIdleShutdown(probe, 0, attachedClients, reasons, options);
    if (stopped !== null) return stopped;
    return { stop: 'keep', activeTurns: 0, attachedClients };
  }
  if (await (options.confirmInterrupt?.(active, reasons) ?? Promise.resolve(false))) return { stop: 'signal', interrupted: active };
  return { stop: 'keep', activeTurns: active, attachedClients };
};

/** Decides how to stop a stale daemon: ask it over the protocol, signal it, or keep it. */
const planStop = async (probe: DaemonProbe, reasons: string[], options: LaunchOptions): Promise<StopPlan> => {
  // A daemon older than daemon.control cannot be asked; SIGTERM makes it close its sessions cleanly.
  if (probe.activeTurns === null) return { stop: 'signal', interrupted: 0 };
  const attachedClients = probe.attachedClients ?? 0;
  if (probe.activeTurns === 0) return planIdleStop(probe, 0, attachedClients, reasons, options);
  return planBusyStop(probe, Math.max(1, probe.activeTurns), reasons, options, attachedClients);
};

const stopStale = async (probe: DaemonProbe, plan: StopPlan, options: LaunchOptions): Promise<void> => {
  if (plan.stop === 'signal') {
    const pid = await daemonPid(probe, options.socketPath);
    if (pid === null) throw new Error('could not find the old daemon process to restart it; stop it with: ' + (process.platform === 'win32' ? 'end the node.exe daemon in Task Manager or Ctrl+C its terminal' : 'pkill -f apps/daemon/src/main.ts'));
    await stopDaemonProcess(pid, options.socketPath);
    return;
  }
  if (!(await waitUntil(async () => !(await canConnect(options.socketPath)), 5_000))) {
    const pid = await daemonPid(probe, options.socketPath);
    if (pid === null) throw new Error('the old daemon did not stop within 5 s; stop it with: ' + (process.platform === 'win32' ? 'taskkill /PID <daemon-pid> /T /F' : 'pkill -f apps/daemon/src/main.ts'));
    await stopDaemonProcess(pid, options.socketPath);
  }
};

/**
 * Makes sure an up-to-date daemon is listening. A daemon running other code
 * or older settings is stopped and started again. Running turns are given
 * time to finish; interrupting them needs `confirmInterrupt`.
 */
export const ensureDaemon = async (options: LaunchOptions): Promise<LaunchResult> => {
  if (!(await canConnect(options.socketPath))) return { status: 'started', pid: await startDaemon(options) };
  const probe = await probeDaemon(options.socketPath);
  try {
    const reasons = await staleReasons(probe.server, options.build);
    if (reasons.length === 0) return { status: 'running' };
    const plan = await planStop(probe, reasons, options);
    if (plan.stop === 'keep') {
      return { status: 'stale', reasons, activeTurns: plan.activeTurns, attachedClients: plan.attachedClients };
    }
    probe.close();
    await stopStale(probe, plan, options);
    // Give the OS a moment to release the socket path before the new daemon binds it.
    await sleep(50);
    return { status: 'restarted', pid: await startDaemon(options), reasons, interrupted: plan.stop === 'signal' ? plan.interrupted : 0 };
  } finally {
    probe.close();
  }
};
