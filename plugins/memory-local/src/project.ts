import { createHash } from 'node:crypto';
import { homedir, tmpdir } from 'node:os';
import { realpath, stat } from 'node:fs/promises';
import { basename, dirname, join, parse, resolve } from 'node:path';
import type { ProjectScopeKind } from './types.ts';

export interface ProjectScope {
  cwd: string;
  root: string;
  projectKey: string;
  projectName: string;
  isGit: boolean;
  kind: ProjectScopeKind;
  broad: boolean;
}

export const projectKeyForPath = (canonicalPath: string): string =>
  `p_${createHash('sha256').update(canonicalPath).digest('hex').slice(0, 16)}`;

export const findGitRoot = async (startCwd: string): Promise<string | null> => {
  let current = startCwd;
  for (let depth = 0; depth < 30; depth += 1) {
    const marker = join(current, '.git');
    try {
      await stat(marker);
      return current;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
  return null;
};

const canonicalOr = async (path: string): Promise<string> => {
  try {
    return await realpath(path);
  } catch {
    return resolve(path);
  }
};

export const isBroadRoot = (root: string, home: string, temp: string): boolean => {
  const normalizedRoot = resolve(root);
  const broadRoots = new Set([
    resolve('/'),
    resolve(home),
    resolve(temp),
    resolve(parse(home).root),
  ]);
  return broadRoots.has(normalizedRoot);
};

export const deriveProject = async (cwd: string): Promise<ProjectScope> => {
  const canonicalCwd = await canonicalOr(cwd);
  const gitRoot = await findGitRoot(canonicalCwd);
  const home = await canonicalOr(homedir());
  const temp = await canonicalOr(tmpdir());
  let root = gitRoot === null ? canonicalCwd : gitRoot;
  try {
    root = await realpath(root);
  } catch {
    // Keep the lexical root when a test or deleted cwd cannot be canonicalized.
  }
  const broad = gitRoot === null && isBroadRoot(root, home, temp);
  const kind: ProjectScopeKind = gitRoot !== null ? 'git' : broad ? 'broad' : 'directory';
  return {
    cwd: canonicalCwd,
    root,
    projectKey: projectKeyForPath(root),
    projectName: basename(root) || 'workspace',
    isGit: gitRoot !== null,
    kind,
    broad,
  };
};
