import { spawn } from 'node:child_process';
import type { ShellCapability, ShellResult } from '@unagent/contracts';
import { BackgroundTable } from './background.ts';
import { DEFAULT_SANDBOX, launchFor, type SandboxConfig } from './sandbox.ts';

const OUTPUT_CAP = 1_000_000;

const killGroup = (pid: number | undefined): void => {
  if (pid === undefined) return;
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    // The process group already exited.
  }
};

/**
 * Runs `/bin/sh -c` in the workspace root inside the OS sandbox (writes only to
 * the workspace and temp, no reads of credential directories, no network).
 * `sandbox: 'off'` runs it with the user's full access.
 */
export const localShell = (root: string, sandbox: SandboxConfig = DEFAULT_SANDBOX): ShellCapability => {
  const background = new BackgroundTable(root, sandbox);
  return {
    spawn: (command, options) => background.start(command, options.sandbox),
    background: () => background.list(),
    killAll: () => background.killAll(),
    exec(command, { timeoutMs, signal, sandbox: wanted }) {
      return new Promise<ShellResult>((resolve, reject) => {
        const launch = launchFor(root, command, wanted === 'off' ? { ...sandbox, mode: 'off' } : sandbox);
        const child = spawn(launch.file, launch.args, { cwd: root, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
        let stdout = '';
        let stderr = '';
        let timedOut = false;
        const append = (current: string, chunk: Buffer): string => (current.length >= OUTPUT_CAP ? current : current + chunk.toString('utf8'));
        child.stdout.on('data', (chunk: Buffer) => (stdout = append(stdout, chunk)));
        child.stderr.on('data', (chunk: Buffer) => (stderr = append(stderr, chunk)));
        const timer = setTimeout(() => {
          timedOut = true;
          killGroup(child.pid);
        }, timeoutMs);
        const onAbort = (): void => killGroup(child.pid);
        signal.addEventListener('abort', onAbort, { once: true });
        child.on('error', (error) => {
          clearTimeout(timer);
          reject(error);
        });
        child.on('close', (exitCode) => {
          clearTimeout(timer);
          signal.removeEventListener('abort', onAbort);
          resolve({ exitCode, stdout: stdout.slice(0, OUTPUT_CAP), stderr: stderr.slice(0, OUTPUT_CAP), timedOut });
        });
      });
    },
  };
};
