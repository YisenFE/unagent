import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

export interface RatatuiLaunchOptions {
  socketPath: string;
  cwd: string;
  sessionId?: string;
  pickSession?: boolean;
}

const crateDir = fileURLToPath(new URL('../../tui-rs', import.meta.url));
const cargoManifest = join(crateDir, 'Cargo.toml');

const rustArgs = (options: RatatuiLaunchOptions): string[] => {
  const args = ['--socket', options.socketPath, '--cwd', options.cwd];
  if (options.sessionId !== undefined) args.push('--session', options.sessionId);
  if (options.pickSession === true) args.push('--pick-session');
  return args;
};

const overrideBinary = (): string | undefined =>
  process.env.UNAGENT_RATATUI_BIN === undefined || process.env.UNAGENT_RATATUI_BIN === ''
    ? undefined
    : process.env.UNAGENT_RATATUI_BIN;

/**
 * Starts the parallel Rust/Ratatui client. Development launches always go through Cargo so source
 * edits are rebuilt; packaged distributions can set UNAGENT_RATATUI_BIN to a native binary. The
 * legacy TypeScript TUI remains the default until the Rust client reaches feature parity.
 */
export const launchRatatui = (options: RatatuiLaunchOptions): Promise<number> => {
  const binary = overrideBinary();
  const args = rustArgs(options);
  const command = binary ?? (existsSync(join(homedir(), '.cargo', 'bin', 'cargo')) ? join(homedir(), '.cargo', 'bin', 'cargo') : 'cargo');
  const commandArgs = binary !== undefined
    ? args
    : ['run', '--quiet', '--manifest-path', cargoManifest, '--', ...args];

  return new Promise((resolve, reject) => {
    // The session picker's readline/keypress machinery can leave Node's TTY
    // ReadStream alive. Once the Rust TUI owns the terminal, pause the parent
    // stream and tolerate the transient EIO/EBADF that can be emitted while
    // the child restores raw mode and exits.
    process.stdin.pause();
    const onStdinError = (error: NodeJS.ErrnoException): void => {
      if (error.code === 'EIO' || error.code === 'EBADF') return;
      process.stdin.off('error', onStdinError);
      throw error;
    };
    process.stdin.on('error', onStdinError);

    const child = spawn(command, commandArgs, {
      stdio: 'inherit',
      env: {
        ...process.env,
        PATH: `${join(homedir(), '.cargo', 'bin')}${process.platform === 'win32' ? ';' : ':'}${process.env.PATH ?? ''}`,
      },
    });

    const forwardSignal = (signal: NodeJS.Signals): void => {
      child.kill(signal);
    };
    process.on('SIGINT', forwardSignal);
    process.on('SIGTERM', forwardSignal);

    child.on('error', (error) => {
      process.off('SIGINT', forwardSignal);
      process.off('SIGTERM', forwardSignal);
      if ((error as NodeJS.ErrnoException).code === 'ENOENT' && binary === undefined) {
        reject(new Error('Rust/Cargo is required for --ui ratatui. Install stable Rust from https://rustup.rs, then retry.'));
        return;
      }
      reject(error);
    });
    child.on('exit', (code, signal) => {
      process.off('SIGINT', forwardSignal);
      process.off('SIGTERM', forwardSignal);
      if (signal !== null) {
        process.kill(process.pid, signal);
        return;
      }
      resolve(code ?? 0);
    });
  });
};
