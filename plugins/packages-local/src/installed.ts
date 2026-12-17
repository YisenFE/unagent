import { randomUUID } from 'node:crypto';
import { chmod, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { renameWithRetry } from '@unagent/contracts';
import type { MarketplaceSource } from './sources.ts';

export interface MarketRecord {
  name: string;
  source: MarketplaceSource;
  /** The clone, or the directory itself for a local marketplace. */
  dir: string;
  commit: string;
  updatedAt: string;
}

export interface PackageRecord {
  /** `<name>@<marketplace>`. */
  id: string;
  name: string;
  marketplace: string;
  commit: string;
  dir: string;
  enabled: boolean;
  installedAt: string;
}

export interface Installed {
  version: 1;
  marketplaces: MarketRecord[];
  packages: PackageRecord[];
}

const EMPTY: Installed = { version: 1, marketplaces: [], packages: [] };

/** `installed.json`; written to a temp file and renamed, so a crash never leaves it half written. */
export const loadInstalled = async (file: string): Promise<Installed> => {
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8')) as Partial<Installed>;
    return { version: 1, marketplaces: parsed.marketplaces ?? [], packages: parsed.packages ?? [] };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return structuredClone(EMPTY);
    throw new Error(`${file} is not readable: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
};

export const saveInstalled = async (file: string, state: Installed): Promise<void> => {
  const temp = `${file}.${randomUUID()}.tmp`;
  await writeFile(temp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  await renameWithRetry(temp, file);
};

/** Makes an installed package read-only: files lose write bits (scripts keep exec), directories become 0555. */
export const freeze = async (dir: string): Promise<void> => {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) await freeze(path);
    else if (entry.isFile()) await chmod(path, (await stat(path)).mode & 0o555);
  }
  await chmod(dir, 0o555);
};

/** Removes a frozen package: directories are made writable first so rm can delete their entries. */
export const removeFrozen = async (dir: string): Promise<void> => {
  const thaw = async (path: string): Promise<void> => {
    await chmod(path, 0o755).catch(() => undefined);
    for (const entry of await readdir(path, { withFileTypes: true }).catch(() => [])) if (entry.isDirectory()) await thaw(join(path, entry.name));
  };
  await thaw(dir);
  await rm(dir, { recursive: true, force: true });
};

export const scratch = async (root: string): Promise<string> => {
  const dir = join(root, `.tmp-${randomUUID()}`);
  await mkdir(dir, { recursive: true });
  return dir;
};
