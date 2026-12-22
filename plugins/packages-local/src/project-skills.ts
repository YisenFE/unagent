import { lstat, readdir, readFile, realpath, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { CommandDefinition, CommandRegistry } from '@unagent/contracts';
import { parseFrontmatter } from './frontmatter.ts';
import { slug, type Skill } from './scan.ts';

const MAX_DESCRIPTION = 1024;

/**
 * Project-local skill directories, in scan order. These cover the common
 * cross-vendor layouts: the generic Agent Skills `skills/`, the cross-vendor
 * `.agents/skills/` convention documented in the knowledge harness, and the
 * Claude Code `.claude/skills/` layout.
 */
export const PROJECT_SKILL_DIRS = ['skills', '.agents/skills', '.claude/skills'] as const;

const isDir = async (path: string): Promise<boolean> =>
  stat(path).then((entry) => entry.isDirectory(), () => false);

const exists = async (path: string): Promise<boolean> => stat(path).then(() => true, () => false);

/** True when `target` is `root` itself or a path below it (both absolute). */
const isInside = (root: string, target: string): boolean => {
  const rel = relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
};

/**
 * Validate a project convention directory (`base` + `entry`) against the
 * project boundary. Every path component from `base` down to the convention
 * root is `lstat`'d so symlinks are detected without following them; each
 * symlink's resolved target must stay inside the realpath'd base, and the
 * convention root itself is realpath-checked as the final containment gate.
 *
 * Returns the lexical convention directory when it is safe to scan, or
 * `null` when it is missing, a broken link, or resolves outside the project.
 * Fail-closed: any resolution error skips the convention.
 */
export const containedConventionDir = async (base: string, entry: string): Promise<string | null> => {
  const baseAbs = resolve(base);
  const dir = resolve(baseAbs, entry);
  const realBase = await realpath(baseAbs).catch(() => null);
  if (realBase === null) return null;
  // Reject lexical escapes (e.g. an `entry` containing `..`).
  const rel = relative(baseAbs, dir);
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null;
  const parts = rel === '' ? [] : rel.split(sep);
  const prefixes: string[] = [baseAbs];
  let prefix = baseAbs;
  for (const part of parts) {
    prefix = join(prefix, part);
    prefixes.push(prefix);
  }
  for (const candidate of prefixes) {
    const info = await lstat(candidate).catch(() => null);
    if (info === null) return null;
    if (!info.isSymbolicLink()) continue;
    const target = await realpath(candidate).catch(() => null);
    // A broken symlink, or a root/parent link pointing outside the project.
    if (target === null || !isInside(realBase, target)) return null;
  }
  const realDir = await realpath(dir).catch(() => null);
  if (realDir === null || !isInside(realBase, realDir)) return null;
  return dir;
};

/** Walk up to the nearest Git root (a .git file or directory); fall back to start. */
export const findGitRoot = async (start: string): Promise<string> => {
  let dir = resolve(start);
  for (let i = 0; i < 64; i += 1) {
    if (await exists(join(dir, '.git'))) return dir;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return resolve(start);
};

/**
 * Read one skill folder (a directory containing SKILL.md). The id is
 * `<prefix>:<name>` so project (`project:`) and user-global (`user:`) skills
 * stay in one command namespace and never collide with package skills.
 */
export const readScopedSkill = async (skillDir: string, prefix: string): Promise<Skill | null> => {
  let raw: string;
  try {
    raw = await readFile(join(skillDir, 'SKILL.md'), 'utf8');
  } catch {
    return null;
  }
  const { data } = parseFrontmatter(raw);
  const frontName = typeof data.name === 'string' ? data.name.trim() : '';
  // `name` keeps the declared value for bare-name lookup; only the id is
  // normalized to a command-safe slug (matching the historical project scan).
  const name = frontName !== '' ? frontName : basename(skillDir);
  const description = typeof data.description === 'string' ? data.description : '';
  return {
    id: `${prefix}:${slug(name)}`,
    name,
    description: description.slice(0, MAX_DESCRIPTION),
    dir: resolve(skillDir),
  };
};

export interface SkillScanOptions {
  /**
   * Accept skill folders that are symlinks. Only for directories the user owns:
   * in a project the repository's author controls where a link points.
   */
  followLinks?: boolean;
  /**
   * Enforce the project boundary: the convention root and every parent
   * component between `base` and it must not resolve outside `base`.
   * Project scans enable this; user-global scans keep following the
   * owner-provided links without a boundary.
   */
  confineRoot?: boolean;
}

/** Scan one convention directory: a direct SKILL.md or one folder per skill. Symlinked folders are skipped unless `followLinks` is set. */
export const scanSkillConvention = async (
  base: string,
  entry: string,
  prefix: string,
  options: SkillScanOptions = {},
): Promise<Skill[]> => {
  let dir = resolve(base, entry);
  // Project-style scans (child links skipped) get the root/parent boundary by
  // default; user-global scans opt into following owner-provided links and opt
  // out of the boundary. `confineRoot` overrides either default.
  const confineRoot = options.confineRoot ?? options.followLinks !== true;
  if (confineRoot) {
    const contained = await containedConventionDir(base, entry);
    if (contained === null) return [];
    dir = contained;
  }
  if (!(await isDir(dir))) return [];
  const out: Skill[] = [];
  const direct = await readScopedSkill(dir, prefix);
  if (direct) out.push(direct);
  const children = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const child of children) {
    const path = join(dir, child.name);
    const linked = options.followLinks === true && child.isSymbolicLink() && (await isDir(path));
    if (!child.isDirectory() && !linked) continue;
    const skill = await readScopedSkill(path, prefix);
    if (skill) out.push(skill);
  }
  return out;
};

/**
 * Discover project skills for a session cwd. Both the cwd and the Git root are
 * scanned, so a session started in a subdirectory still finds repo-root
 * skills. Results are de-duplicated by real directory and id; earlier bases
 * and conventions win.
 */
export const discoverProjectSkills = async (cwd: string): Promise<Skill[]> => {
  const root = resolve(cwd);
  const gitRoot = await findGitRoot(root);
  const bases = [...new Set([gitRoot, root])];
  const byDir = new Set<string>();
  const byId = new Set<string>();
  const skills: Skill[] = [];
  for (const base of bases) {
    for (const entry of PROJECT_SKILL_DIRS) {
      const found = await scanSkillConvention(base, entry, 'project', { confineRoot: true });
      for (const skill of found) {
        if (byDir.has(skill.dir) || byId.has(skill.id)) continue;
        byDir.add(skill.dir);
        byId.add(skill.id);
        skills.push(skill);
      }
    }
  }
  return skills;
};

/** Register discovered skills as session commands; per-command failures are skipped. */
export const registerSkills = async (
  registry: CommandRegistry,
  skills: readonly Skill[],
  toDefinition: (skill: Skill) => CommandDefinition,
): Promise<{ registered: number; skipped: number }> => {
  let registered = 0;
  let skipped = 0;
  for (const skill of skills) {
    try {
      registry.register(toDefinition(skill));
      registered += 1;
    } catch {
      skipped += 1;
    }
  }
  return { registered, skipped };
};

/** Register discovered project skills as session commands; per-command failures are skipped. */
export const registerProjectSkills = async (
  registry: CommandRegistry,
  cwd: string,
  toDefinition: (skill: Skill) => CommandDefinition,
): Promise<{ registered: number; skipped: number }> => {
  const skills = await discoverProjectSkills(cwd);
  return registerSkills(registry, skills, toDefinition);
};
