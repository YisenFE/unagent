import { existsSync, realpathSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { HarnessError } from '@unagent/contracts';
import { findBwrap, resolveNativeShell, resolveWindowsShell, type ShellPlatformDeps } from './shell-platform.ts';

/**
 * How shell commands are confined. `auto` uses the OS sandbox (macOS
 * sandbox-exec, Linux bubblewrap) and refuses to run when none is available;
 * `off` runs commands with the user's full access (allow-all).
 */
export interface SandboxConfig {
  mode: 'auto' | 'off';
  /** Outbound network for sandboxed commands; off by default. */
  network: boolean;
  /** Extra directories commands may write, besides the workspace and the temp directory. */
  writable: string[];
  /** Directories commands may not read; defaults cover credentials and unAgent's own settings. */
  denyRead: string[];
  /** Read-only exceptions inside denied directories: installed packages, whose skill scripts must run. */
  allowRead: string[];
}

/** Credentials and unAgent's settings (it holds API keys); relative to the home directory. */
const SECRET_DIRS = ['.ssh', '.aws', '.gnupg', '.kube', '.docker', '.config/gcloud', '.azure', '.unAgent'];

export const defaultDenyRead = (home = homedir()): string[] => SECRET_DIRS.map((dir) => join(home, dir));

/** Installed plugin packages hold no secrets, so their skill scripts may be read and run. */
export const defaultAllowRead = (home = homedir()): string[] => [join(home, '.unAgent', 'packages')];

export const DEFAULT_SANDBOX: SandboxConfig = { mode: 'auto', network: false, writable: [], denyRead: defaultDenyRead(), allowRead: defaultAllowRead() };

/** Real path when it exists (macOS /tmp is /private/tmp; the sandbox matches real paths), else as given. */
const real = (path: string): string => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};

const quote = (path: string): string => JSON.stringify(path);

const writableRoots = (root: string, config: SandboxConfig): string[] => [...new Set([root, real(tmpdir()), real('/tmp'), ...config.writable.map(real)])];

/**
 * Seatbelt policy: deny everything, then allow running programs, reading files
 * except the secret directories, writing only the workspace and temp, and the
 * network only when configured.
 */
export const seatbeltProfile = (root: string, config: SandboxConfig): string =>
  [
    '(version 1)',
    '(deny default)',
    '(allow process-exec process-fork)',
    '(allow signal (target same-sandbox))',
    '(allow sysctl-read)',
    '(allow mach-lookup)',
    '(allow ipc-posix-shm)',
    '(allow pseudo-tty)',
    '(allow file-read*)',
    ...config.denyRead.map((dir) => `(deny file-read* (subpath ${quote(real(dir))}))`),
    // A later rule wins in Seatbelt, so these reopen read access below a denied directory.
    ...config.allowRead.map((dir) => `(allow file-read* (subpath ${quote(real(dir))}))`),
    `(allow file-write* ${writableRoots(root, config).map((dir) => `(subpath ${quote(dir)})`).join(' ')})`,
    '(allow file-write* (literal "/dev/null") (literal "/dev/zero") (regex #"^/dev/tty") (regex #"^/dev/fd/"))',
    '(allow file-ioctl (literal "/dev/null") (regex #"^/dev/tty"))',
    ...(config.network ? ['(allow network*)'] : []),
  ].join('\n');

/**
 * bubblewrap arguments: the whole filesystem read-only, the writable roots
 * bound read-write, the secret directories hidden, and no network namespace
 * unless configured.
 */
export const bwrapArgs = (root: string, config: SandboxConfig, command: string): string[] => [
  '--ro-bind', '/', '/',
  '--dev', '/dev',
  '--proc', '/proc',
  ...writableRoots(root, config).flatMap((dir) => ['--bind', dir, dir]),
  ...config.denyRead.filter((dir) => existsSync(dir)).flatMap((dir) => ['--tmpfs', real(dir)]),
  // Bound after the tmpfs, so they show through the hidden directory, read-only.
  ...config.allowRead.filter((dir) => existsSync(dir)).flatMap((dir) => ['--ro-bind', real(dir), real(dir)]),
  '--unshare-user', '--unshare-pid', '--unshare-ipc',
  ...(config.network ? [] : ['--unshare-net']),
  '--die-with-parent', '--new-session',
  '--chdir', root,
  '/bin/sh', '-c', command,
];

const SANDBOX_EXEC = '/usr/bin/sandbox-exec';

// Platform binary discovery (PATH delimiter + absolute fallbacks) lives in shell-platform.ts.
export interface Launch {
  file: string;
  args: string[];
  /** Short name for results, e.g. "sandbox-exec"; null when not sandboxed. */
  sandbox: string | null;
}

/** How to run `command` in `root` under `config`; throws when `auto` finds no sandbox on this platform. */
export const launchFor = (
  root: string,
  command: string,
  config: SandboxConfig,
  platform: NodeJS.Platform = process.platform,
  deps: ShellPlatformDeps = {},
): Launch => {
  const arch = deps.arch ?? process.arch;
  if (config.mode === 'off') {
    const shell = resolveNativeShell(command, { ...deps, platform, arch });
    return { file: shell.file, args: shell.args, sandbox: null };
  }
  if (platform === 'darwin' && existsSync(SANDBOX_EXEC)) {
    return { file: SANDBOX_EXEC, args: ['-p', seatbeltProfile(root, config), '/bin/sh', '-c', command], sandbox: 'sandbox-exec' };
  }
  const bwrap = platform === 'linux' ? findBwrap({ ...deps, platform: 'linux' }) : null;
  if (bwrap !== null) return { file: bwrap, args: bwrapArgs(root, config, command), sandbox: 'bubblewrap' };
  if (platform === 'win32') {
    if (arch !== 'x64') {
      throw new HarnessError('config_invalid', 'Windows compatibility targets x64 (64-bit) only; got architecture ' + arch + '.');
    }
    // Explicit degradation: this version has no Seatbelt/bwrap equivalent on
    // Windows. Use the native shell (Git Bash preferred, cmd fallback); the
    // workspace path boundary and the approval pipeline (default ask mode
    // gates every destructive shell call) remain the enforcement boundaries.
    const shell = resolveWindowsShell(command, { ...deps, platform, arch });
    return { file: shell.file, args: shell.args, sandbox: null };
  }
  throw new HarnessError(
    'config_invalid',
    platform === 'linux'
      ? 'shell commands run sandboxed, but bubblewrap (bwrap) is not installed; install it, or switch approval to allow-all (full access, no sandbox) with /approval'
      : `no OS sandbox is available on ${platform}; switch approval to allow-all (full access, no sandbox) with /approval to run commands`,
  );
};
