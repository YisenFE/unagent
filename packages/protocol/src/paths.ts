import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export const HOME_DIR_NAME = '.unAgent';

/** Per-user directory for settings, sessions and the daemon socket. `UNAGENT_HOME` overrides it. */
export const unagentHome = (env: NodeJS.ProcessEnv = process.env): string => resolve(env.UNAGENT_HOME ?? join(homedir(), HOME_DIR_NAME));

export const settingsPath = (home: string): string => join(home, 'settings.toml');

export const defaultSocketPath = (dataDir: string): string => join(dataDir, 'daemon.sock');

/** Windows compatibility targets 64-bit x86_64 only; 32-bit and ARM64 are out of scope. */
export const isWindowsX64 = (
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): boolean => platform === 'win32' && arch === 'x64';

const BACKSLASH = String.fromCharCode(92);

/** The Win32 named-pipe namespace prefix (two leading backslashes, then dot, pipe, trailing backslash). */
const winPipePrefix = (): string => BACKSLASH.repeat(2) + '.' + BACKSLASH + 'pipe' + BACKSLASH;

/**
 * RPC endpoint shared by the daemon and every client.
 *
 * POSIX (macOS/Linux): a Unix domain socket file at <dataDir>/daemon.sock.
 * Windows x64: a named pipe in the global pipe namespace, named
 * unagent-daemon-<sha256 of the resolved data dir, first 16 hex chars>.
 * Hashing the data dir lets daemon and clients agree without a filesystem
 * socket. Other Windows architectures use the POSIX path and are unsupported
 * under the x64-only compatibility scope.
 */
export const socketEndpoint = (
  dataDir: string,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): string => {
  if (!isWindowsX64(platform, arch)) return defaultSocketPath(dataDir);
  const suffix = createHash('sha256').update(resolve(dataDir)).digest('hex').slice(0, 16);
  return winPipePrefix() + 'unagent-daemon-' + suffix;
};
