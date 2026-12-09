import { describe, expect, it } from 'vitest';
import {
  findBwrap,
  pathDirs,
  resolveNativeShell,
  resolveWindowsShell,
  windowsPosixShellCandidates,
} from '../src/shell-platform.ts';

const env = {
  ProgramFiles: 'C:/Program Files',
  'ProgramFiles(x86)': 'C:/Program Files (x86)',
  LOCALAPPDATA: 'C:/Users/me/AppData/Local',
  PATH: 'C:/Program Files/Git/cmd;C:/Windows/System32',
  ComSpec: 'C:/Windows/System32/cmd.exe',
} as NodeJS.ProcessEnv;

describe('shell-platform', () => {
  it('splits PATH with the Windows delimiter on win32 and colon on POSIX', () => {
    expect(pathDirs('C:/Git/bin;C:/Windows', 'win32')).toEqual(['C:/Git/bin', 'C:/Windows']);
    expect(pathDirs('/usr/bin:/bin', 'linux')).toEqual(['/usr/bin', '/bin']);
  });

  it('prefers an existing Git Bash sh.exe on Windows x64', () => {
    const candidates = windowsPosixShellCandidates(env);
    const sh = candidates.find((candidate) => candidate.endsWith('Git/bin/sh.exe'));
    expect(sh).toBeTruthy();
    const shell = resolveWindowsShell('ls -la', {
      env,
      arch: 'x64',
      exists: (path) => path === sh,
    });
    expect(shell).toEqual({ file: sh, args: ['-c', 'ls -la'], kind: 'posix-sh', posix: true });
  });

  it('falls back to cmd.exe when no POSIX shell exists', () => {
    const shell = resolveWindowsShell('dir', { env, arch: 'x64', exists: () => false });
    expect(shell).toEqual({
      file: 'C:/Windows/System32/cmd.exe',
      args: ['/d', '/c', 'dir'],
      kind: 'cmd',
      posix: false,
    });
  });

  it('resolves /bin/sh on POSIX', () => {
    const shell = resolveNativeShell('echo hi', { platform: 'darwin', arch: 'arm64' });
    expect(shell.file).toBe('/bin/sh');
    expect(shell.args).toEqual(['-c', 'echo hi']);
  });

  it('rejects non-x64 Windows architectures', () => {
    expect(() => resolveNativeShell('ls', { platform: 'win32', arch: 'ia32', env, exists: () => false })).toThrow(/x64/);
    expect(() => resolveNativeShell('ls', { platform: 'win32', arch: 'arm64', env, exists: () => false })).toThrow(/x64/);
  });

  it('finds bwrap on PATH or absolute fallbacks', () => {
    expect(findBwrap({ env: { PATH: '/usr/bin' }, exists: (path) => path === '/usr/bin/bwrap' })).toBe('/usr/bin/bwrap');
    expect(findBwrap({ env: { PATH: '' }, exists: (path) => path === '/usr/local/bin/bwrap' })).toBe('/usr/local/bin/bwrap');
    expect(findBwrap({ env: { PATH: '' }, exists: () => false })).toBeNull();
  });
});
