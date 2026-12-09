import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_SANDBOX, bwrapArgs, launchFor, localShell, seatbeltProfile, type SandboxConfig } from '../src/index.ts';

const config: SandboxConfig = { mode: 'auto', network: false, writable: ['/opt/cache'], denyRead: ['/home/u/.ssh', '/home/u/.unAgent'], allowRead: ['/home/u/.unAgent/packages'] };

describe('shell sandbox', () => {
  it('builds a deny-by-default Seatbelt profile: workspace and temp writable, secrets unreadable, no network', () => {
    const profile = seatbeltProfile('/w', config);
    expect(profile).toContain('(deny default)');
    expect(profile).toContain('(deny file-read* (subpath "/home/u/.ssh"))');
    // The exception comes after the deny, so it wins.
    expect(profile.indexOf('(allow file-read* (subpath "/home/u/.unAgent/packages"))')).toBeGreaterThan(profile.indexOf('(deny file-read* (subpath "/home/u/.unAgent"))'));
    expect(profile).toMatch(/\(allow file-write\* \(subpath "\/w"\)[^\n]*\(subpath "\/opt\/cache"\)\)/);
    expect(profile).not.toContain('network');
    expect(seatbeltProfile('/w', { ...config, network: true })).toContain('(allow network*)');
  });

  it('builds bubblewrap arguments: read-only root, writable binds, no network namespace by default', () => {
    const args = bwrapArgs('/w', config, 'echo hi');
    expect(args.slice(0, 3)).toEqual(['--ro-bind', '/', '/']);
    expect(args.join(' ')).toContain('--bind /w /w');
    expect(args).toContain('--unshare-net');
    expect(args.slice(-3)).toEqual(['/bin/sh', '-c', 'echo hi']);
    expect(bwrapArgs('/w', { ...config, network: true }, 'x')).not.toContain('--unshare-net');
  });

  it('uses the native Windows shell on x64 with explicit degradation', () => {
    const winEnv = { ComSpec: 'C:/Windows/System32/cmd.exe' } as NodeJS.ProcessEnv;
    const cmd = launchFor('/w', 'ls', config, 'win32', { arch: 'x64', env: winEnv, exists: () => false });
    expect(cmd).toEqual({ file: 'C:/Windows/System32/cmd.exe', args: ['/d', '/c', 'ls'], sandbox: null });

    const gitSh = 'C:/Program Files/Git/bin/sh.exe';
    const bash = launchFor('/w', 'ls', config, 'win32', {
      arch: 'x64',
      env: { ProgramFiles: 'C:/Program Files' } as NodeJS.ProcessEnv,
      exists: (path) => path === gitSh,
    });
    expect(bash).toEqual({ file: gitSh, args: ['-c', 'ls'], sandbox: null });

    const off = launchFor('/w', 'ls', { ...config, mode: 'off' }, 'win32', {
      arch: 'x64',
      env: winEnv,
      exists: () => false,
    });
    expect(off.file).toBe('C:/Windows/System32/cmd.exe');
  });

  it('rejects Windows architectures outside x64', () => {
    expect(() => launchFor('/w', 'ls', config, 'win32', { arch: 'ia32' })).toThrow(/x64/);
    expect(() => launchFor('/w', 'ls', config, 'win32', { arch: 'arm64' })).toThrow(/x64/);
  });

  it('keeps the POSIX unsandboxed shell for explicit off mode', () => {
    expect(launchFor('/w', 'ls', { ...config, mode: 'off' }, 'darwin')).toEqual({
      file: '/bin/sh',
      args: ['-c', 'ls'],
      sandbox: null,
    });
  });

  it('reports a missing Linux sandbox with an actionable error', () => {
    expect(() => launchFor('/w', 'ls', config, 'linux', { env: { PATH: '' }, exists: () => false })).toThrow(/bubblewrap/);
  });

  it.runIf(process.platform === 'darwin')('reopens a read-only exception below a denied directory on macOS', async () => {
    const base = await realpath(await mkdtemp(join(tmpdir(), 'ua-sbx-allow-')));
    await mkdir(join(base, 'home', 'packages'), { recursive: true });
    await writeFile(join(base, 'home', 'settings.toml'), 'api_key = "secret"');
    await writeFile(join(base, 'home', 'packages', 'SKILL.md'), 'skill text');
    await mkdir(join(base, 'workspace'));
    const shell = localShell(join(base, 'workspace'), { ...DEFAULT_SANDBOX, denyRead: [join(base, 'home')], allowRead: [join(base, 'home', 'packages')] });
    const run = (command: string) => shell.exec(command, { timeoutMs: 10_000, signal: new AbortController().signal });
    expect((await run(`cat ${join(base, 'home', 'packages', 'SKILL.md')}`)).stdout).toBe('skill text');
    expect((await run(`cat ${join(base, 'home', 'settings.toml')}`)).exitCode).not.toBe(0);
    // Read-only: the exception grants file-read only; writes stay limited to the workspace and temp (where this test lives).
    expect(seatbeltProfile('/w', DEFAULT_SANDBOX)).not.toMatch(/allow file-write\*[^\n]*\.unAgent/);
  });

  it.runIf(process.platform === 'darwin')('confines a real command on macOS', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'ua-sbx-')));
    const shell = localShell(root, DEFAULT_SANDBOX);
    const run = (command: string) => shell.exec(command, { timeoutMs: 10_000, signal: new AbortController().signal });
    expect((await run('echo ok > inside.txt && cat inside.txt')).stdout.trim()).toBe('ok');
    const escape = await run(`echo x > ${join(homedir(), 'ua-sbx-escape-test.txt')}`);
    expect(escape.exitCode).not.toBe(0);
    expect(escape.stderr).toContain('Operation not permitted');
    expect((await run(`ls ${join(homedir(), '.unAgent')}`)).exitCode).not.toBe(0);
    expect((await run('git --version')).exitCode).toBe(0);
    // Full access (allow-all) lifts the sandbox.
    const unsandboxed = await shell.exec(`ls ${join(homedir(), '.unAgent')} >/dev/null && echo seen`, { timeoutMs: 10_000, signal: new AbortController().signal, sandbox: 'off' });
    expect(unsandboxed.stdout.trim()).toBe('seen');
  });
});
