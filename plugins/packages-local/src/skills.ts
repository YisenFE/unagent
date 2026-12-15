import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';
import type { ToolDefinition, ToolResult } from '@unagent/contracts';
import { discoverGlobalSkills } from './global-skills.ts';
import type { PackageManager } from './manager.ts';
import { discoverProjectSkills } from './project-skills.ts';
import type { Skill } from './scan.ts';

const MAX_FILE = 200_000;
const MAX_LISTED = 200;
const MAX_DESCRIPTION = 1024;

const failed = (message: string): ToolResult => ({ status: 'error', code: 'failed', message });

/** Skills of enabled packages, by id. */
export const enabledSkills = async (manager: PackageManager): Promise<Skill[]> =>
  (await manager.enabled()).flatMap(({ components }) => components.skills);

/**
 * All skills a session can use, in precedence order: enabled package skills,
 * then project skills (more specific than the user's home), then user-global
 * skills from `<home>/skills`. Ids are normally namespaced (`<pkg>:`,
 * `project:`, `user:`); if a package happens to use the reserved `user`/
 * `project` prefix, the local entry registered for this session wins the same
 * id (matching the session command registry's local-over-parent merge), so the
 * prompt list and the `skill` tool resolve to the same skill.
 */
export const skillsForContext = async (manager: PackageManager, cwd?: string, home?: string): Promise<Skill[]> => {
  const installed = await enabledSkills(manager);
  const project = cwd === undefined ? [] : await discoverProjectSkills(cwd).catch(() => [] as Skill[]);
  const global = home === undefined ? [] : await discoverGlobalSkills(home).catch(() => [] as Skill[]);
  const byId = new Map<string, Skill>();
  for (const skill of [...installed, ...project, ...global]) byId.set(skill.id, skill);
  return [...byId.values()];
};

/** Names and descriptions for the system prompt; the body loads only when the model asks for it. */
export const skillsSection = async (manager: PackageManager, cwd?: string, home?: string): Promise<string | null> => {
  const skills = await skillsForContext(manager, cwd, home);
  if (skills.length === 0) return null;
  return [
    '# Skills',
    '',
    'Skills hold instructions for specific kinds of work. Before a task one of them covers, call the skill tool with its name and follow what it returns. Package skills come from installed packages; `user:` skills live in the unAgent home `skills/` directory and apply everywhere; `project:` skills are discovered from the current project\'s `skills/`, `.agents/skills/` and `.claude/skills/` directories.',
    '',
    ...skills.map((skill) => `- ${skill.id}: ${skill.description.slice(0, MAX_DESCRIPTION)}`),
  ].join('\n');
};

/** Files of a skill, relative to its directory, without following links out of it. */
const listFiles = async (dir: string, prefix = ''): Promise<string[]> => {
  const out: string[] = [];
  for (const entry of await readdir(join(dir, prefix), { withFileTypes: true }).catch(() => [])) {
    const path = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) out.push(...(await listFiles(dir, path)));
    else if (entry.isFile()) out.push(path);
    if (out.length >= MAX_LISTED) break;
  }
  return out.slice(0, MAX_LISTED);
};

/** Reads `file` inside the skill directory; a path or link that leads out of it is refused. */
const readInside = async (dir: string, file: string): Promise<string> => {
  const target = await realpath(join(dir, file));
  const rel = relative(await realpath(dir), target);
  if (rel.startsWith('..') || isAbsolute(rel)) throw new Error(`"${file}" is outside the skill`);
  if ((await stat(target)).size > MAX_FILE) throw new Error(`"${file}" is larger than ${MAX_FILE} bytes`);
  return readFile(target, 'utf8');
};

/** Loads a skill's SKILL.md, or one of its bundled files. Read-only; reaches only the skill's own directory. */
export const createSkillTool = (manager: PackageManager, home?: string): ToolDefinition => ({
  name: 'skill',
  description: [
    'Load an available skill by name (from the Skills list in your instructions) and follow what it says.',
    'Without `file` it returns SKILL.md and the list of the skill\'s files; with `file` it returns that file, e.g. references/REFERENCE.md.',
    'Scripts a skill mentions live in its directory, shown as "Base directory"; run them with the shell tool.',
  ].join(' '),
  input: {
    type: 'object',
    properties: { name: { type: 'string', description: 'Skill name, e.g. "notes:summarize".' }, file: { type: 'string', description: 'A file inside the skill, relative to it.' } },
    required: ['name'],
    additionalProperties: false,
  },
  annotations: { readOnly: true },
  async execute(input, ctx) {
    const { name, file } = input as { name: string; file?: string };
    const skills = await skillsForContext(manager, ctx.cwd, home);
    const skill = skills.find((item) => item.id === name) ?? skills.find((item) => item.name === name);
    if (skill === undefined) return failed(`no skill "${name}"; available: ${skills.map((item) => item.id).join(', ') || 'none'}`);
    try {
      if (file !== undefined) return { status: 'ok', output: await readInside(skill.dir, file) };
      const body = await readInside(skill.dir, 'SKILL.md');
      const files = (await listFiles(skill.dir)).filter((path) => path !== 'SKILL.md');
      return { status: 'ok', output: [`Skill ${skill.id}`, `Base directory: ${skill.dir}`, ...(files.length === 0 ? [] : [`Files: ${files.join(', ')}`]), '', body].join('\n') };
    } catch (error) {
      return failed(error instanceof Error ? error.message : String(error));
    }
  },
});
