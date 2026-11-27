import { cp, mkdir, readFile, rm, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { cloneAt } from './git.ts';

export const NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

/** Where a marketplace comes from: a directory on disk (read in place) or a git repository. */
export type MarketplaceSource = { kind: 'local'; path: string } | { kind: 'git'; url: string; ref?: string };

/** A package entry's `source`, in Claude Code's marketplace format. */
export type PackageSource =
  | { source: 'path'; path: string }
  | { source: 'github'; repo: string; ref?: string; sha?: string }
  | { source: 'url'; url: string; ref?: string; sha?: string }
  | { source: 'git-subdir'; url: string; path: string; ref?: string; sha?: string }
  | { source: 'unsupported'; kind: string };

export interface MarketplaceEntry {
  name: string;
  description: string;
  category?: string;
  version?: string;
  author?: string;
  homepage?: string;
  source: PackageSource;
}

export interface Marketplace {
  name: string;
  description: string;
  entries: MarketplaceEntry[];
}

const str = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined);

/** `owner/repo[#ref]`, a git URL `[#ref]`, or a path (`/`, `./`, `../`, `~/`). */
export const parseMarketplaceSource = (input: string, cwd: string): MarketplaceSource => {
  const text = input.trim();
  if (/^(\/|\.\.?\/|~\/)/.test(text)) return { kind: 'local', path: text.startsWith('~/') ? join(homedir(), text.slice(2)) : resolve(cwd, text) };
  const [base = '', ref] = text.split('#');
  const pinned = ref === undefined || ref === '' ? {} : { ref };
  if (/^[\w.-]+\/[\w.-]+$/.test(base)) return { kind: 'git', url: `https://github.com/${base}.git`, ...pinned };
  return { kind: 'git', url: base, ...pinned };
};

const pinOf = (raw: Record<string, unknown>): { ref?: string; sha?: string } => {
  const ref = str(raw.ref);
  const sha = str(raw.sha) ?? str(raw.commit);
  return { ...(ref === undefined ? {} : { ref }), ...(sha === undefined ? {} : { sha }) };
};

/** One entry's source; anything this client cannot fetch (npm, command sources) is kept as unsupported. */
export const readPackageSource = (raw: unknown): PackageSource => {
  if (typeof raw === 'string') return { source: 'path', path: raw };
  const value = (raw ?? {}) as Record<string, unknown>;
  const kind = str(value.source) ?? 'unknown';
  const repo = str(value.repo);
  const url = str(value.url);
  const path = str(value.path);
  if (kind === 'github' && repo !== undefined) return { source: 'github', repo, ...pinOf(value) };
  if (kind === 'url' && url !== undefined) return { source: 'url', url, ...pinOf(value) };
  if (kind === 'git-subdir' && url !== undefined && path !== undefined) return { source: 'git-subdir', url, path, ...pinOf(value) };
  return { source: 'unsupported', kind };
};

/** Reads `.claude-plugin/marketplace.json` under `root` (or `root` itself when it is the JSON file). */
export const readMarketplace = async (root: string): Promise<Marketplace> => {
  const file = (await stat(root)).isFile() ? root : join(root, '.claude-plugin', 'marketplace.json');
  const json = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
  const name = str(json.name);
  if (name === undefined || !NAME.test(name)) throw new Error(`${file}: marketplace "name" is missing or invalid`);
  const plugins = Array.isArray(json.plugins) ? (json.plugins as Record<string, unknown>[]) : [];
  const entries = plugins.flatMap((entry): MarketplaceEntry[] => {
    const entryName = str(entry.name);
    if (entryName === undefined || !NAME.test(entryName)) return [];
    const optional = {
      category: str(entry.category), version: str(entry.version), homepage: str(entry.homepage),
      author: typeof entry.author === 'object' && entry.author !== null ? str((entry.author as Record<string, unknown>).name) : str(entry.author),
    };
    const present = Object.fromEntries(Object.entries(optional).filter(([, value]) => value !== undefined)) as Partial<MarketplaceEntry>;
    return [{ name: entryName, description: str(entry.description) ?? '', source: readPackageSource(entry.source), ...present }];
  });
  return { name, description: str(json.description) ?? '', entries };
};

/** `inner` must stay inside `root`, so an entry cannot point a package at files outside its marketplace or repository. */
const inside = (root: string, inner: string): string => {
  const target = resolve(root, inner);
  const rel = relative(root, target);
  if (rel.startsWith('..') || isAbsolute(rel)) throw new Error(`path "${inner}" leaves its repository`);
  return target;
};

/**
 * Puts the package's files at `dest` and returns the commit they came from.
 * A path entry is copied from the marketplace (`marketplaceCommit`); git
 * entries are cloned at their pinned ref and commit.
 */
export const fetchPackage = async (entry: MarketplaceEntry, marketRoot: string, marketplaceCommit: string, dest: string, work: string): Promise<string> => {
  const { source } = entry;
  if (source.source === 'unsupported') throw new Error(`${entry.name}: "${source.kind}" sources are not supported`);
  if (source.source === 'path') {
    await cp(inside(marketRoot, source.path), dest, { recursive: true, filter: (file) => !file.includes('/.git/') && !file.endsWith('/.git') });
    return marketplaceCommit;
  }
  const url = source.source === 'github' ? `https://github.com/${source.repo}.git` : source.url;
  const clone = join(work, 'clone');
  await mkdir(work, { recursive: true });
  try {
    const commit = await cloneAt(url, clone, source);
    const from = source.source === 'git-subdir' ? inside(clone, source.path) : clone;
    await cp(from, dest, { recursive: true, filter: (file) => !file.includes('/.git/') && !file.endsWith('/.git') });
    return commit;
  } finally {
    await rm(clone, { recursive: true, force: true });
  }
};
