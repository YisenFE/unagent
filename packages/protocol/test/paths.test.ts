import { describe, expect, it } from 'vitest';
import { defaultSocketPath, isWindowsX64, socketEndpoint, unagentHome } from '../src/paths.ts';

const BS = String.fromCharCode(92);
const pipePrefix = BS.repeat(2) + '.' + BS + 'pipe' + BS + 'unagent-daemon-';
const winDir = ['C:', 'Users', 'me', '.unAgent'].join(BS);
const otherWinDir = ['C:', 'Users', 'other', '.unAgent'].join(BS);

describe('socketEndpoint', () => {
  it('uses the Unix socket file on macOS and Linux', () => {
    expect(socketEndpoint('/Users/me/.unAgent', 'darwin', 'arm64')).toBe(
      defaultSocketPath('/Users/me/.unAgent'),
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
    expect(socketEndpoint(winDir, 'win32', 'ia32')).toBe(defaultSocketPath(winDir));
  });

  it('resolves the home directory from UNAGENT_HOME', () => {
    expect(unagentHome({ UNAGENT_HOME: '/tmp/ua-home' })).toBe('/tmp/ua-home');
  });
});
