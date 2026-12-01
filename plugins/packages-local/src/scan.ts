import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import { parseFrontmatter, text } from './frontmatter.ts';
import { readPackageMcp, type PackageServer, type ParseIssue } from './mcp.ts';

export interface Skill {
  /** As the model and slash commands see it: `<package>:<skill>`. */
  id: string;
  name: string;
  description: string;
  /** The skill's directory; the `skill` tool reads only inside it. */
  dir: string;
}

export interface PackageCommand {
  /** `<package>:<command>`. */
  id: string;
  description: string;
  argumentHint?: string;
  body: string;
}

export interface Components {
  name: string;
  version?: string;
  description: string;
  skills: Skill[];
  commands: PackageCommand[];
  /** `.mcp.json`: MCP servers the package brings, loaded while it is enabled. */
  mcpServers: PackageServer[];
  /** Entries of `.mcp.json` that were skipped, and why. */
  mcpIssues: ParseIssue[];
  /** Components this client does not load, e.g. "hooks". */
  unsupported: string[];
  /** The README's opening text, without headings, badges or HTML, for the package details. */
  readme?: string;
}

const README_CHARS = 450;

/** Markdown links, emphasis and inline code as plain text. */
const plain = (text: string): string =>
  text.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/(\*\*|__|\*|_|`)(.+?)\1/g, '$2').replace(/\s+/g, ' ').trim();

/**
 * The first prose paragraphs of README.md: headings, badges, HTML, code,
 * lists, tables and "**Label:**" blocks are skipped, and it stops at the
 * first section heading after some prose, so it stays a short summary.
 */
const readmeExcerpt = async (root: string): Promise<string | undefined> => {
  const file = await within(root, 'README.md');
  if (file === null) return undefined;
  const text = (await readFile(file, 'utf8')).replace(/```[\s\S]*?```/g, '').replace(/<[^>]+>/g, '');
  const picked: string[] = [];
  for (const raw of text.split(/\n\s*\n/)) {
    const part = raw.trim();
    if (part.startsWith('#')) {
      if (picked.length > 0) break;
      continue;
    }
    if (part === '' || /^(!?\[|[-*+|>]|\d+\.|\*\*[^*]+:\*\*)/.test(part)) continue;
    picked.push(plain(part));
    if (picked.join(' ').length >= README_CHARS || picked.length === 2) break;
  }
  const out = picked.join(' ');
  return out === '' ? undefined : (out.length <= README_CHARS ? out : `${out.slice(0, README_CHARS - 1).trimEnd()}…`);
};

const exists = (path: string): Promise<boolean> => stat(path).then(() => true, () => false);

/** A command or skill name as a slash command segment: lowercase letters, digits and dashes. */
export const slug = (name: string): string => name.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64) || 'unnamed';

/** Resolves a manifest path; it must stay inside the package once symlinks are followed. */
const within = async (root: string, path: string): Promise<string | null> => {
  const target = await realpath(resolve(root, path)).catch(() => null);
  if (target === null) return null;
  const rel = relative(await realpath(root), target);
  return rel.startsWith('..') || isAbsolute(rel) ? null : target;
};

const paths = (value: unknown): string[] => (typeof value === 'string' ? [value] : Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []);

const readSkill = async (pkg: string, dir: string): Promise<Skill | null> => {
  const file = join(dir, 'SKILL.md');
  if (!(await exists(file))) return null;
  const { data } = parseFrontmatter(await readFile(file, 'utf8'));
  const name = slug(text(data.name) ?? basename(dir));
  return { id: `${slug(pkg)}:${name}`, name, description: text(data.description) ?? '', dir };
};

/** `skills/` (plus manifest `skills` dirs): each is one skill holding SKILL.md, or a folder of skill folders. A root SKILL.md is a one-skill package. */
const scanSkills = async (root: string, pkg: string, manifest: Record<string, unknown>): Promise<Skill[]> => {
  const dirs = ['skills', ...paths(manifest.skills)];
  const found: Skill[] = [];
  for (const entry of dirs) {
    const dir = await within(root, entry);
    if (dir === null) continue;
    const direct = await readSkill(pkg, dir);
    if (direct !== null) {
      found.push(direct);
      continue;
    }
    for (const child of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (!child.isDirectory()) continue;
      const inner = await within(root, join(dir, child.name));
      const skill = inner === null ? null : await readSkill(pkg, inner);
      if (skill !== null) found.push(skill);
    }
  }
  if (found.length === 0 && manifest.skills === undefined) {
    const single = await readSkill(pkg, root);
    if (single !== null) found.push(single);
  }
  return [...new Map(found.map((skill) => [skill.id, skill])).values()];
};

const readCommand = async (pkg: string, file: string): Promise<PackageCommand> => {
  const { data, body } = parseFrontmatter(await readFile(file, 'utf8'));
  const hint = text(data['argument-hint']);
  return { id: `${slug(pkg)}:${slug(basename(file, '.md'))}`, description: text(data.description) ?? '', body, ...(hint === undefined ? {} : { argumentHint: hint }) };
};

/** The manifest's object form: `{ name: { source | content, description, argumentHint } }`. */
const mappedCommands = async (root: string, pkg: string, map: Record<string, unknown>): Promise<PackageCommand[]> => {
  const out: PackageCommand[] = [];
  for (const [name, raw] of Object.entries(map)) {
    const entry = (raw ?? {}) as Record<string, unknown>;
    const file = typeof entry.source === 'string' ? await within(root, entry.source) : null;
    const parsed = file === null ? null : await readCommand(pkg, file);
    const body = typeof entry.content === 'string' ? entry.content : parsed?.body;
    if (body === undefined) continue;
    const description = typeof entry.description === 'string' ? entry.description : (parsed?.description ?? '');
    const hint = typeof entry.argumentHint === 'string' ? entry.argumentHint : parsed?.argumentHint;
    out.push({ id: `${slug(pkg)}:${slug(name)}`, description, body, ...(hint === undefined ? {} : { argumentHint: hint }) });
  }
  return out;
};

/** `commands/*.md`, or the manifest's `commands` (paths of files or directories, or an object map), which replace the default. */
const scanCommands = async (root: string, pkg: string, manifest: Record<string, unknown>): Promise<PackageCommand[]> => {
  const { commands } = manifest;
  if (typeof commands === 'object' && commands !== null && !Array.isArray(commands)) return mappedCommands(root, pkg, commands as Record<string, unknown>);
  const out: PackageCommand[] = [];
  for (const entry of commands === undefined ? ['commands'] : paths(commands)) {
    const path = await within(root, entry);
    if (path === null) continue;
    if ((await stat(path)).isFile()) {
      if (path.endsWith('.md')) out.push(await readCommand(pkg, path));
      continue;
    }
    for (const child of (await readdir(path)).filter((name) => name.endsWith('.md')).sort()) {
      const file = await within(root, join(path, child));
      if (file !== null) out.push(await readCommand(pkg, file));
    }
  }
  return out;
};

/** A component the client does not load: a manifest key, and/or a path in the package (`null` for none). */
const UNSUPPORTED: readonly [string, string | null, string][] = [
  ['agents', 'agents', 'agents (coming later)'],
  ['hooks', 'hooks/hooks.json', 'hooks (not supported)'],
  ['mcpServers', null, 'MCP servers declared in plugin.json (put them in .mcp.json)'],
  ['lspServers', '.lsp.json', 'LSP servers (not supported)'],
  ['outputStyles', 'output-styles', 'output styles (not supported)'],
  ['', 'monitors/monitors.json', 'monitors (not supported)'],
  ['', 'unagent/plugin.json', 'unAgent kernel plugins (coming later)'],
];

/** What a package directory contains, read from its manifest (optional) and the standard layout. */
export const scanPackage = async (root: string, fallbackName: string): Promise<Components> => {
  const manifestFile = join(root, '.claude-plugin', 'plugin.json');
  const manifest = (await exists(manifestFile) ? JSON.parse(await readFile(manifestFile, 'utf8')) : {}) as Record<string, unknown>;
  const name = typeof manifest.name === 'string' && manifest.name !== '' ? manifest.name : fallbackName;
  const unsupported: string[] = [];
  for (const [key, path, label] of UNSUPPORTED) {
    const declared = key !== '' && manifest[key] !== undefined;
    const present = path !== null && await exists(join(root, path));
    if (declared || present) unsupported.push(label);
  }
  const readme = await readmeExcerpt(root);
  const mcp = await readPackageMcp(root, process.env);
  return {
    name,
    ...(readme === undefined ? {} : { readme }),
    description: typeof manifest.description === 'string' ? manifest.description : '',
    ...(typeof manifest.version === 'string' ? { version: manifest.version } : {}),
    skills: await scanSkills(root, name, manifest),
    commands: await scanCommands(root, name, manifest),
    mcpServers: mcp.servers,
    mcpIssues: mcp.issues,
    unsupported,
  };
};
