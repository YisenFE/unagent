import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';

export type ShellKind = 'posix-sh' | 'cmd';

export interface ResolvedShell {
  file: string;
  args: string[];
  kind: ShellKind;
  /** True for a POSIX-compatible shell (/bin/sh or Git Bash sh). */
  posix: boolean;
}

export interface ShellPlatformDeps {
  platform?: NodeJS.Platform;
  arch?: string;
  env?: NodeJS.ProcessEnv;
  exists?: (path: string) => boolean;
}

const normalizeSlashes = (value: string): string => value.split(String.fromCharCode(92)).join('/');

/** Split PATH using the platform delimiter (';' on Windows, ':' elsewhere). */
export const pathDirs = (envPath: string | undefined, platform: NodeJS.Platform = process.platform): string[] =>
  (envPath ?? '').split(platform === 'win32' ? ';' : delimiter).filter((dir) => dir.length > 0);

/**
 * Candidate locations of a POSIX shell on native Windows. Agent commands and
 * the tool guidance assume /bin/sh semantics, so Git for Windows' sh/bash is
 * preferred when installed. Paths are normalized to forward slashes, which
 * Node and the Windows APIs accept and which keep the source unambiguous.
 *
 * The bare `bash.exe` entries in `System32`/`WindowsApps` are the WSL launcher
 * stubs, not a POSIX shell reachable with Windows paths; selecting them would
 * run commands inside WSL while the cwd stays a `D:\...` path. They are
 * filtered out unless a real Git Bash was found earlier.
 */
export const windowsPosixShellCandidates = (env: NodeJS.ProcessEnv = process.env): string[] => {
  const programFiles = env.ProgramFiles ?? 'C:/Program Files';
  const programFilesX86 = env['ProgramFiles(x86)'] ?? 'C:/Program Files (x86)';
  const candidates = [
    join(programFiles, 'Git', 'bin', 'sh.exe'),
    join(programFiles, 'Git', 'usr', 'bin', 'sh.exe'),
    join(programFilesX86, 'Git', 'bin', 'sh.exe'),
  ];
  if (env.LOCALAPPDATA) candidates.push(join(env.LOCALAPPDATA, 'Programs', 'Git', 'bin', 'sh.exe'));
  const systemRoot = env.SystemRoot ?? 'C:/Windows';
  const wslStubs = new Set([
    normalizeSlashes(join(systemRoot, 'System32', 'bash.exe')).toLowerCase(),
    normalizeSlashes(join(env.LOCALAPPDATA ?? '', 'Microsoft', 'WindowsApps', 'bash.exe')).toLowerCase(),
  ]);
  for (const dir of pathDirs(env.PATH, 'win32')) {
    for (const name of ['sh.exe', 'bash.exe']) {
      const candidate = normalizeSlashes(join(dir, name));
      if (wslStubs.has(candidate.toLowerCase())) continue;
      candidates.push(candidate);
    }
  }
  return candidates.map(normalizeSlashes);
};

/** Resolve the Windows x64 shell: Git Bash/POSIX sh when available, else cmd.exe. */
export const resolveWindowsShell = (command: string, deps: ShellPlatformDeps = {}): ResolvedShell => {
  const env = deps.env ?? process.env;
  const exists = deps.exists ?? existsSync;
  for (const candidate of windowsPosixShellCandidates(env)) {
    if (exists(candidate)) {
      return { file: candidate, args: ['-c', command], kind: 'posix-sh', posix: true };
    }
  }
  const comSpec = env.ComSpec ?? 'cmd.exe';
  return { file: comSpec, args: ['/d', '/c', command], kind: 'cmd', posix: false };
};

/** The POSIX shell used on macOS/Linux and by the Seatbelt/bwrap wrappers. */
export const posixShell = (command: string): ResolvedShell => ({
  file: '/bin/sh',
  args: ['-c', command],
  kind: 'posix-sh',
  posix: true,
});

/**
 * Resolve the native shell for a command. Windows support is x64 only;
 * 32-bit and ARM64 Windows are explicitly out of scope.
 */
export const resolveNativeShell = (command: string, deps: ShellPlatformDeps = {}): ResolvedShell => {
  const platform = deps.platform ?? process.platform;
  const arch = deps.arch ?? process.arch;
  if (platform === 'win32') {
    if (arch !== 'x64') {
      throw new Error('Windows compatibility targets x64 (64-bit) only; got architecture ' + arch + '.');
    }
    return resolveWindowsShell(command, deps);
  }
  return posixShell(command);
};

/** Locate bubblewrap: PATH first, then common absolute install locations. */
export const findBwrap = (deps: ShellPlatformDeps = {}): string | null => {
  const env = deps.env ?? process.env;
  const exists = deps.exists ?? existsSync;
  const candidates = pathDirs(env.PATH, 'linux').map((dir) => join(dir, 'bwrap'));
  candidates.push('/usr/bin/bwrap', '/usr/local/bin/bwrap', '/bin/bwrap');
  for (const candidate of candidates) {
    if (exists(candidate)) return candidate;
  }
  return null;
};

/**
 * Kill a spawned command and everything it started. On POSIX the child runs in
 * its own detached process group, so signal the whole group; on Windows use
 * taskkill /T to terminate the process tree.
 */
export const killProcessTree = (pid: number | undefined): void => {
  if (pid === undefined) return;
  if (process.platform === 'win32') {
    execFile('taskkill', ['/PID', String(pid), '/T', '/F'], () => {
      // The process may already have exited; taskkill errors are expected then.
    });
    return;
  }
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    // The process group already exited.
  }
};
