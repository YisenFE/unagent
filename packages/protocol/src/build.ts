import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';

export const hashText = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 16);

/** Directories whose source the daemon runs; a change in any of them means a running daemon is stale. */
const DAEMON_SOURCE_ROOTS = ['packages', 'plugins', 'apps/daemon'];
const SKIPPED_DIRS = new Set(['node_modules', 'test', '.git']);

const collect = async (root: string, dir: string, out: string[]): Promise<void> => {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRS.has(entry.name)) await collect(root, path, out);
    } else if (entry.name.endsWith('.ts') || entry.name === 'package.json') {
      out.push(relative(root, path));
    }
  }
};

/**
 * Fingerprint of the daemon's code: its sources, every package and plugin it
 * loads, and the lockfile. The daemon reports it; the TUI computes it from the
 * same checkout and restarts the daemon when they differ.
 */
export const computeBuildId = async (repoRoot: string): Promise<string> => {
  const files: string[] = [];
  for (const dir of DAEMON_SOURCE_ROOTS) await collect(repoRoot, join(repoRoot, dir), files);
  files.push('pnpm-lock.yaml');
  const hash = createHash('sha256');
  for (const file of files.sort()) {
    hash.update(`${file}\0`);
    hash.update(await readFile(join(repoRoot, file)).catch(() => Buffer.alloc(0)));
    hash.update('\0');
  }
  return hash.digest('hex').slice(0, 16);
};
