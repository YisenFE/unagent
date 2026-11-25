import { spawn } from 'node:child_process';
import type { BackgroundProcess } from '@unagent/contracts';
import { launchFor, type SandboxConfig } from './sandbox.ts';

/** Output kept per process between reads; older bytes are dropped first. */
export const BACKGROUND_BUFFER = 200_000;
/** Background processes one session may have at once (running or not yet removed). */
export const MAX_BACKGROUND = 8;

const killGroup = (pid: number | undefined): void => {
  if (pid === undefined) return;
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    // Already exited.
  }
};

/**
 * Background commands of one workspace: started in the same OS sandbox as
 * exec, each in its own process group so kill reaches its children.
 */
export class BackgroundTable {
  private readonly root: string;
  private readonly sandbox: SandboxConfig;
  private readonly processes = new Map<string, BackgroundProcess>();
  private next = 0;

  constructor(root: string, sandbox: SandboxConfig) {
    this.root = root;
    this.sandbox = sandbox;
  }

  start(command: string, wanted: 'on' | 'off' | undefined): BackgroundProcess {
    // Finished processes whose output was read make room first.
    for (const [id, entry] of this.processes) if (!entry.running && entry.read().output === '') this.processes.delete(id);
    if (this.processes.size >= MAX_BACKGROUND) throw new Error(`at most ${MAX_BACKGROUND} background commands; stop one with shell_kill first`);
    const launch = launchFor(this.root, command, wanted === 'off' ? { ...this.sandbox, mode: 'off' } : this.sandbox);
    const child = spawn(launch.file, launch.args, { cwd: this.root, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let buffer = '';
    let dropped = 0;
    let exit: number | null | undefined;
    let running = true;
    const append = (chunk: Buffer): void => {
      buffer += chunk.toString('utf8');
      if (buffer.length > BACKGROUND_BUFFER) {
        dropped += buffer.length - BACKGROUND_BUFFER;
        buffer = buffer.slice(-BACKGROUND_BUFFER);
      }
    };
    child.stdout.on('data', append);
    child.stderr.on('data', append);
    child.on('error', (error) => {
      append(Buffer.from(`\n[failed to start: ${error.message}]\n`));
      running = false;
      exit = null;
    });
    child.on('close', (code) => {
      running = false;
      exit = code;
    });
    const id = `bg${(this.next += 1)}`;
    const entry: BackgroundProcess = {
      id,
      command,
      read: () => {
        const out = { output: buffer, dropped };
        buffer = '';
        dropped = 0;
        return out;
      },
      exitCode: () => exit,
      get running() {
        return running;
      },
      kill: () => killGroup(child.pid),
    };
    this.processes.set(id, entry);
    return entry;
  }

  list(): BackgroundProcess[] {
    return [...this.processes.values()];
  }

  killAll(): void {
    for (const entry of this.processes.values()) entry.kill();
    this.processes.clear();
  }
}
