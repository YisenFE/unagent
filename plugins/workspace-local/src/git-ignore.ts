import { execFile } from 'node:child_process';

const TIMEOUT_MS = 5_000;
const MAX_LIST_BYTES = 16 * 1024 * 1024;

/** The caller's environment without the variables that would point git at another repository. */
const gitEnv = (): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_OPTIONAL_LOCKS: '0' };
  for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_PREFIX']) delete env[name];
  return env;
};

/**
 * Paths under `cwd` that git ignores, relative to it. A fully ignored directory
 * is one entry without its contents. Empty outside a git work tree, without
 * git, or when git fails: search then simply covers more.
 */
const listIgnored = (cwd: string): Promise<Set<string>> =>
  new Promise((resolve) => {
    execFile(
      'git',
      // fsmonitor may name a program to run, and the repository controls its own config.
      ['-c', 'core.fsmonitor=false', 'ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'],
      { cwd, timeout: TIMEOUT_MS, maxBuffer: MAX_LIST_BYTES, windowsHide: true, env: gitEnv() },
      (error, stdout) => {
        if (error !== null) return resolve(new Set());
        resolve(new Set(stdout.split('\0').filter((path) => path !== '').map((path) => path.replace(/\/$/, ''))));
      },
    );
  });

/** The part of a glob before its first wildcard segment, e.g. `dist/js` for `dist/js/*.js`. */
const literalBase = (pattern: string): string => {
  const segments = pattern.replace(/^(?:\.\/)+/, '').split('/');
  const magic = segments.findIndex((segment) => /[*?[{]/.test(segment));
  return (magic === -1 ? segments : segments.slice(0, magic)).join('/');
};

/**
 * Predicate for `walkGlob` that skips what git ignores. A pattern that spells
 * out an ignored path (`dist/*.js`, `.env`) asks for it, so it is not skipped.
 */
export const gitIgnoreFor = async (cwd: string, pattern: string): Promise<(relativePath: string) => boolean> => {
  const ignored = await listIgnored(cwd);
  const base = literalBase(pattern);
  for (const path of ignored) {
    if (base === path || base.startsWith(`${path}/`)) ignored.delete(path);
  }
  return (relativePath) => ignored.has(relativePath);
};
