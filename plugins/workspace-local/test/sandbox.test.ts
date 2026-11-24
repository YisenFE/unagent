import { mkdtemp, realpath } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_SANDBOX, bwrapArgs, launchFor, localShell, resolveSandboxConfig, seatbeltProfile, type SandboxConfig } from '../src/index.ts';

const config: SandboxConfig = { mode: 'auto', network: false, writable: ['/opt/cache'], denyRead: ['/home/u/.ssh'] };

describe('shell sandbox', () => {
  it('builds a deny-by-default Seatbelt profile: workspace and temp writable, secrets unreadable, no network', () => {
    const profile = seatbeltProfile('/w', config);
    expect(profile).toContain('(deny default)');
    expect(profile).toContain('(deny file-read* (subpath "/home/u/.ssh"))');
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

  it('refuses to run unsandboxed unless the sandbox is turned off', () => {
    expect(() => launchFor('/w', 'ls', config, 'win32')).toThrow(/no OS sandbox is available on win32/);
    expect(launchFor('/w', 'ls', { ...config, mode: 'off' }, 'win32')).toEqual({ file: '/bin/sh', args: ['-c', 'ls'], sandbox: null });
  });

  it('keeps credentials and unAgent settings hidden even when the user adds paths', () => {
    const resolved = resolveSandboxConfig({ mode: 'auto', denyRead: ['/data/private'] });
    expect(resolved.denyRead).toEqual(expect.arrayContaining([join(homedir(), '.ssh'), join(homedir(), '.unAgent'), '/data/private']));
    expect(() => resolveSandboxConfig({ mode: 'loose' })).toThrow(/"sandbox.mode" must be "auto" or "off"/);
    expect(() => resolveSandboxConfig({ writable: ['relative/dir'] })).toThrow(/absolute paths/);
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
  });
});
