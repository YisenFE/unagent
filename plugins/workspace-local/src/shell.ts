import { spawn } from 'node:child_process';
import type { ShellCapability, ShellResult } from '@unagent/contracts';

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
 * Runs `/bin/sh -c` in the workspace root. Not a sandbox: the command can reach
 * anything the daemon user can. The caller's approval is the safety gate.
 */
export const localShell = (root: string): ShellCapability => ({
  exec(command, { timeoutMs, signal }) {
    return new Promise<ShellResult>((resolve, reject) => {
      const child = spawn('/bin/sh', ['-c', command], { cwd: root, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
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
});
