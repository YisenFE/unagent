import { createHash } from 'node:crypto';
import { relative } from 'node:path';
import type { SafeFs } from './safe-fs.ts';
import { isObject } from './types.ts';

export interface FileHash {
  sha256: string;
  bytes: number;
}

export interface BaselineManifest {
  schemaVersion: 1;
  updatedAt: string;
  files: Record<string, FileHash>;
}

export interface BaselineDiff {
  added: string[];
  modified: string[];
  deleted: string[];
  current: BaselineManifest;
  previous: BaselineManifest | null;
}

const isManifest = (value: unknown): value is BaselineManifest =>
  isObject(value) && value.schemaVersion === 1 && isObject(value.files);

const isTracked = (relativePath: string): boolean => {
  if (relativePath === 'baseline.json' || relativePath.startsWith('jobs/') || relativePath.startsWith('locks/')) return false;
  return relativePath.endsWith('.md') || relativePath.endsWith('.json');
};

export const computeManifest = async (fs: SafeFs, nowIso: string): Promise<BaselineManifest> => {
  const absoluteFiles = await fs.walkFiles([], '');
  const files: Record<string, FileHash> = {};
  for (const absolute of absoluteFiles) {
    const path = relative(fs.root, absolute);
    if (!isTracked(path)) continue;
    const content = await fs.readText(path.split('/'));
    files[path] = {
      sha256: createHash('sha256').update(content).digest('hex'),
      bytes: Buffer.byteLength(content),
    };
  }
  return { schemaVersion: 1, updatedAt: nowIso, files };
};

export const readBaseline = async (fs: SafeFs): Promise<BaselineManifest | null> => {
  try {
    return await fs.readJson(['baseline.json'], isManifest);
  } catch {
    return null;
  }
};

export const diffFromBaseline = async (fs: SafeFs, now: string): Promise<BaselineDiff> => {
  const previous = await readBaseline(fs);
  const current = await computeManifest(fs, now);
  const before = previous?.files ?? {};
  const added: string[] = [];
  const modified: string[] = [];
  for (const [path, hash] of Object.entries(current.files)) {
    const old = before[path];
    if (!old) added.push(path);
    else if (old.sha256 !== hash.sha256) modified.push(path);
  }
  const deleted = Object.keys(before).filter((path) => !current.files[path]);
  return { added: added.sort(), modified: modified.sort(), deleted: deleted.sort(), current, previous };
};

export const writeBaseline = async (fs: SafeFs, manifest: BaselineManifest): Promise<void> => {
  await fs.writeJson(['baseline.json'], manifest);
};

export const renderDiffReport = (diff: BaselineDiff, maxChars = 20_000): string => {
  const lines = ['# Memory workspace diff', ''];
  for (const path of diff.added) lines.push(`A ${path}`);
  for (const path of diff.modified) lines.push(`M ${path}`);
  for (const path of diff.deleted) lines.push(`D ${path}`);
  if (diff.added.length + diff.modified.length + diff.deleted.length === 0) lines.push('No changes since baseline.');
  return lines.join('\n').slice(0, maxChars);
};
