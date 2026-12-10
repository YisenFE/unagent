import { readdir, readFile, stat } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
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

const readProjectSkill = async (skillDir: string): Promise<Skill | null> => {
  let raw: string;
  try {
    raw = await readFile(join(skillDir, 'SKILL.md'), 'utf8');
  } catch {
    return null;
  }
  const { data } = parseFrontmatter(raw);
  const frontName = typeof data.name === 'string' ? data.name.trim() : '';
  const name = frontName !== '' ? frontName : basename(skillDir);
  const description = typeof data.description === 'string' ? data.description : '';
  return {
    // The project: prefix keeps project commands distinct from installed package commands.
    id: 'project:' + slug(name),
    name,
    description: description.slice(0, MAX_DESCRIPTION),
    dir: resolve(skillDir),
  };
};

/** Scan one convention directory: a direct SKILL.md or one folder per skill. */
const scanConvention = async (base: string, entry: string): Promise<Skill[]> => {
  const dir = resolve(base, entry);
  if (!(await isDir(dir))) return [];
  const out: Skill[] = [];
  const direct = await readProjectSkill(dir);
  if (direct) out.push(direct);
  const children = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const child of children) {
    // Symlinked folders are not followed (Dirent reports them as symlinks), matching package scan.
    if (!child.isDirectory()) continue;
    const skill = await readProjectSkill(join(dir, child.name));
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
      const found = await scanConvention(base, entry);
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

/** Register discovered project skills as session commands; per-command failures are skipped. */
export const registerProjectSkills = async (
  registry: CommandRegistry,
  cwd: string,
  toDefinition: (skill: Skill) => CommandDefinition,
): Promise<{ registered: number; skipped: number }> => {
  const skills = await discoverProjectSkills(cwd);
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
