import { createHash } from 'node:crypto';
import { realpath, stat } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';

export interface ProjectScope {
  cwd: string;
  root: string;
  projectKey: string;
  projectName: string;
  isGit: boolean;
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

export const deriveProject = async (cwd: string): Promise<ProjectScope> => {
  let canonicalCwd: string;
  try {
    canonicalCwd = await realpath(cwd);
  } catch {
    canonicalCwd = resolve(cwd);
  }
  const gitRoot = await findGitRoot(canonicalCwd);
  let root = gitRoot === null ? canonicalCwd : gitRoot;
  try {
    root = await realpath(root);
  } catch {
    // Keep the lexical root when a test or deleted cwd cannot be canonicalized.
  }
  return {
    cwd: canonicalCwd,
    root,
    projectKey: projectKeyForPath(root),
    projectName: basename(root) || 'workspace',
    isGit: gitRoot !== null,
  };
};
