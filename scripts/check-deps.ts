import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Layers that must stay free of runtime dependencies (besides contracts). */
const ZERO_DEP_PACKAGES = ['packages/contracts', 'packages/kernel', 'packages/protocol'];
const ZERO_DEP_ALLOWED = new Set(['@unagent/contracts']);

interface Manifest {
  name?: string;
  dependencies?: Record<string, string>;
}

const readManifest = async (dir: string): Promise<Manifest | null> => {
  try {
    return JSON.parse(await readFile(join(dir, 'package.json'), 'utf8')) as Manifest;
  } catch (error) {
    // A directory without package.json is not a workspace package.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
};

const listDirs = async (dir: string): Promise<string[]> => {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    return entries.filter((entry) => entry.isDirectory()).map((entry) => join(dir, entry.name));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
};

export const checkWorkspace = async (root: string): Promise<string[]> => {
  const violations: string[] = [];
  for (const rel of ZERO_DEP_PACKAGES) {
    const manifest = await readManifest(join(root, rel));
    for (const dep of Object.keys(manifest?.dependencies ?? {})) {
      if (!ZERO_DEP_ALLOWED.has(dep)) violations.push(`${rel}: runtime dependency "${dep}" is not allowed in a zero-dependency layer`);
    }
  }
  for (const dir of await listDirs(join(root, 'plugins'))) {
    const manifest = await readManifest(dir);
    for (const dep of Object.keys(manifest?.dependencies ?? {})) {
      if (dep === '@unagent/kernel' || dep.startsWith('@unagent/plugin-')) {
        violations.push(`${manifest?.name ?? dir}: plugins must not depend on "${dep}"`);
      }
    }
  }
  return violations;
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = join(fileURLToPath(new URL('.', import.meta.url)), '..');
  const violations = await checkWorkspace(root);
  if (violations.length > 0) {
    for (const line of violations) console.error(line);
    process.exit(1);
  }
  console.log('dependency layering: ok');
}
