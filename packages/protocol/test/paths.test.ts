import { resolve, win32 as win32Path } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isWindowsX64, socketEndpoint, unagentHome } from '../src/paths.ts';

const BS = String.fromCharCode(92);
const pipePrefix = BS.repeat(2) + '.' + BS + 'pipe' + BS + 'unagent-daemon-';
const winDir = ['C:', 'Users', 'me', '.unAgent'].join(BS);
const otherWinDir = ['C:', 'Users', 'other', '.unAgent'].join(BS);

describe('socketEndpoint', () => {
  it('uses the Unix socket file on macOS and Linux', () => {
    expect(socketEndpoint('/Users/me/.unAgent', 'darwin', 'arm64')).toBe(
      '/Users/me/.unAgent/daemon.sock',
    );
    expect(socketEndpoint('/home/me/.unAgent', 'linux', 'x64')).toBe('/home/me/.unAgent/daemon.sock');
  });

  it('uses a stable per-user named pipe on Windows x64', () => {
    const a = socketEndpoint(winDir, 'win32', 'x64');
    const b = socketEndpoint(winDir, 'win32', 'x64');
    expect(a).toBe(b);
    expect(a.startsWith(pipePrefix)).toBe(true);
    const suffix = a.slice(pipePrefix.length);
    expect(suffix).toMatch(/^[0-9a-f]{16}$/);
  });

  it('derives different pipe names for different data dirs', () => {
    expect(socketEndpoint(winDir, 'win32', 'x64')).not.toBe(
      socketEndpoint(otherWinDir, 'win32', 'x64'),
    );
  });

  it('does not provide the Windows pipe endpoint for non-x64 architectures', () => {
    expect(isWindowsX64('win32', 'ia32')).toBe(false);
    expect(isWindowsX64('win32', 'arm64')).toBe(false);
    // A non-x64 Windows target falls back to the platform path module's
    // `daemon.sock` join (not the host path module, which matters on Linux CI).
    expect(socketEndpoint(winDir, 'win32', 'ia32')).toBe(win32Path.join(winDir, 'daemon.sock'));
  });

  it('resolves the home directory from UNAGENT_HOME', () => {
    // `unagentHome` resolves with the host path module; on Windows a POSIX
    // absolute-looking path is anchored to the current drive.
    expect(unagentHome({ UNAGENT_HOME: '/tmp/ua-home' })).toBe(resolve('/tmp/ua-home'));
  });
});
