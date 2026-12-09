import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { canConnect } from '@unagent/protocol';

const run = promisify(execFile);

/** Only a process whose command line runs this file is treated as a daemon. */
const DAEMON_ENTRY = 'apps/daemon/src/main.ts';

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export const waitUntil = async (check: () => Promise<boolean>, timeoutMs: number): Promise<boolean> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return true;
    await sleep(50);
  }
  return false;
};

/** Pids holding the socket file open. Empty when lsof is missing or nothing matches (lsof then exits 1). */
const socketHolders = async (socketPath: string): Promise<number[]> => {
  // Windows has no lsof/socket-file mapping; PID discovery scans node processes.
  if (process.platform === 'win32') return [];
  try {
    const { stdout } = await run('lsof', ['-t', socketPath]);
    return stdout.split('\n').map(Number).filter((pid) => Number.isInteger(pid) && pid > 0);
  } catch {
    return [];
  }
};

const commandLine = async (pid: number): Promise<string> => {
  if (process.platform === 'win32') {
    try {
      const filter = 'ProcessId=' + pid;
      const { stdout } = await run('powershell.exe', [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        '(Get-CimInstance Win32_Process -Filter "' + filter + '").CommandLine',
      ]);
      return stdout.trim();
    } catch {
      return '';
    }
  }
  try {
    return (await run('ps', ['-o', 'command=', '-p', String(pid)])).stdout.trim();
  } catch {
    return '';
  }
};

/**
 * The unagent-daemon process that holds `socketPath`, or null. Connected
 * clients also hold the socket, so a holder must also be running the daemon entry.
 */
/** Windows: list node.exe PIDs from tasklist CSV, then match the daemon entry via command line. */
const windowsDaemonPids = async (): Promise<number[]> => {
  try {
    const { stdout } = await run('tasklist', ['/FI', 'IMAGENAME eq node.exe', '/FO', 'CSV', '/NH']);
    const pids: number[] = [];
    for (const line of stdout.split('\n')) {
      const parts = line.split('","');
      const image = (parts[0] ?? '').replace(/^"/, '').toLowerCase();
      const pidText = (parts[1] ?? '').replace(/"$/, '');
      if (image === 'node.exe' && pidText !== '') {
        const pid = Number(pidText);
        if (Number.isInteger(pid) && pid > 0) pids.push(pid);
      }
    }
    return pids;
  } catch {
    return [];
  }
};

export const findDaemonPid = async (socketPath: string): Promise<number | null> => {
  if (process.platform === 'win32') {
    for (const pid of await windowsDaemonPids()) {
      if (pid !== process.pid && (await commandLine(pid)).includes(DAEMON_ENTRY)) return pid;
    }
    return null;
  }
  for (const pid of await socketHolders(socketPath)) {
    if (pid !== process.pid && (await commandLine(pid)).includes(DAEMON_ENTRY)) return pid;
  }
  return null;
};

const signal = (pid: number, name: NodeJS.Signals): boolean => {
  try {
    process.kill(pid, name);
    return true;
  } catch {
    // The process already exited.
    return false;
  }
};

const stopped = (socketPath: string) => async (): Promise<boolean> => !(await canConnect(socketPath));

/**
 * Stops a daemon process: SIGTERM lets it close sessions (running turns are
 * logged as interrupted and recover on resume); SIGKILL follows after 5 s.
 */
export const stopDaemonProcess = async (pid: number, socketPath: string): Promise<void> => {
  if (process.platform === 'win32') {
    try {
      await run('taskkill', ['/PID', String(pid), '/T']);
    } catch {
      // The daemon may already have exited.
    }
    if (await waitUntil(stopped(socketPath), 5_000)) return;
    try {
      await run('taskkill', ['/PID', String(pid), '/T', '/F']);
    } catch {
      // Ignore; the wait below reports failure if the endpoint is still live.
    }
    if (!(await waitUntil(stopped(socketPath), 2_000))) {
      throw new Error('could not stop the old daemon (pid ' + pid + '); stop it with: taskkill /PID ' + pid + ' /T /F');
    }
    return;
  }
  if (!signal(pid, 'SIGTERM')) return;
  if (await waitUntil(stopped(socketPath), 5_000)) return;
  signal(pid, 'SIGKILL');
  if (!(await waitUntil(stopped(socketPath), 2_000))) throw new Error(`could not stop the old daemon (pid ${pid}); stop it with: kill -9 ${pid}`);
};
