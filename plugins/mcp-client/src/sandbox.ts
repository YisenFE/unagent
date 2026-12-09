import { existsSync, realpathSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * How a local MCP server process is confined. Unlike shell commands it gets
 * the network (most servers call an API), but it still cannot read
 * credentials or unAgent's settings, and writes only to its data directory,
 * temp, and the package-manager caches npx and uvx need. The same rules as
 * workspace-local's shell sandbox, kept here because plugins do not import
 * each other.
 */
const SECRET_DIRS = ['.ssh', '.aws', '.gnupg', '.kube', '.docker', '.config/gcloud', '.azure', '.unAgent'];
const CACHE_DIRS = ['.npm', '.cache', 'Library/Caches', '.local/share/uv', '.bun'];

const real = (path: string): string => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};

const quote = (path: string): string => JSON.stringify(path);

export interface Confinement {
  denyRead: string[];
  allowRead: string[];
  writable: string[];
}

export const confinementFor = (dataDir: string | undefined, home = homedir()): Confinement => ({
  denyRead: SECRET_DIRS.map((dir) => join(home, dir)),
  allowRead: [join(home, '.unAgent', 'packages'), ...(dataDir === undefined ? [] : [dataDir])],
  writable: [...new Set([real(tmpdir()), real('/tmp'), ...CACHE_DIRS.map((dir) => join(home, dir)), ...(dataDir === undefined ? [] : [dataDir])])],
});

export const seatbeltProfile = (rules: Confinement): string => [
  '(version 1)', '(deny default)', '(allow process-exec process-fork)', '(allow signal (target same-sandbox))',
  '(allow sysctl-read)', '(allow mach-lookup)', '(allow ipc-posix-shm)', '(allow network*)', '(allow file-read*)',
  ...rules.denyRead.map((dir) => `(deny file-read* (subpath ${quote(real(dir))}))`),
  ...rules.allowRead.map((dir) => `(allow file-read* (subpath ${quote(real(dir))}))`),
  `(allow file-write* ${rules.writable.map((dir) => `(subpath ${quote(real(dir))})`).join(' ')})`,
  '(allow file-write* (literal "/dev/null") (regex #"^/dev/fd/"))',
].join('\n');

const findOnPath = (name: string): string | null => {
  for (const dir of (process.env.PATH ?? '').split(process.platform === 'win32' ? ';' : ':'))
    if (dir !== '' && existsSync(join(dir, name))) return join(dir, name);
  return null;
};

/** The command that runs `command args` confined; throws on a platform without an OS sandbox, instead of running it unconfined. */
export const confined = (command: string, args: readonly string[], rules: Confinement, platform: NodeJS.Platform = process.platform): { command: string; args: string[] } => {
  if (platform === 'darwin' && existsSync('/usr/bin/sandbox-exec')) return { command: '/usr/bin/sandbox-exec', args: ['-p', seatbeltProfile(rules), command, ...args] };
  const bwrap = platform === 'linux' ? findOnPath('bwrap') : null;
  if (bwrap !== null) {
    return {
      command: bwrap,
      args: [
        '--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc',
        ...rules.writable.filter((dir) => existsSync(dir)).flatMap((dir) => ['--bind', real(dir), real(dir)]),
        ...rules.denyRead.filter((dir) => existsSync(dir)).flatMap((dir) => ['--tmpfs', real(dir)]),
        ...rules.allowRead.filter((dir) => existsSync(dir)).flatMap((dir) => ['--ro-bind', real(dir), real(dir)]),
        '--unshare-user', '--unshare-pid', '--unshare-ipc', '--die-with-parent', '--new-session',
        command, ...args,
      ],
    };
  }
  if (platform === 'win32' && process.arch === 'x64') {
    // Windows has no seatbelt/bwrap equivalent here; MCP servers are
    // operator-configured commands, so launch them directly.
    return { command, args: [...args] };
  }
  throw new Error(`local MCP servers run in an OS sandbox (sandbox-exec or bubblewrap), and none is available on ${platform}`);
};
