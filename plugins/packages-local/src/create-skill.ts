import { lstat, mkdir, realpath, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { CommandDefinition, SessionEvent } from '@unagent/contracts';
import { GLOBAL_SKILLS_DIR } from './global-skills.ts';
import { findGitRoot } from './project-skills.ts';

/**
 * `/create-skill <name> [--global|--project] [description...]`
 *
 * Scaffolds a new Agent-Skills directory with a frontmatter `SKILL.md`. The
 * default location is the user-global `<home>/skills` (available in every
 * session); `--project` writes `.agents/skills` at the session's Git root.
 * The command writes a fixed template: it never overwrites an existing skill.
 */

const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_NAME_LENGTH = 64;
const MAX_DESCRIPTION_LENGTH = 1024;
const DEFAULT_DESCRIPTION = 'TODO: describe what this skill does and when the agent should use it.';

export type SkillLocation = 'global' | 'project';

export interface CreateSkillArgs {
  name?: string;
  location: SkillLocation;
  description: string;
  error?: string;
}

export const USAGE = 'usage: /create-skill <name> [--global|--project] [description] — name is kebab-case (e.g. release-notes); default location is the global unAgent skills directory.';

/** Strict kebab-case check so the name can never escape the skills root. */
export const isValidSkillName = (name: string): boolean =>
  name.length >= 1 && name.length <= MAX_NAME_LENGTH && SKILL_NAME.test(name);

export const humanizeSkillName = (name: string): string =>
  name
    .split('-')
    .filter((part) => part !== '')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');

/** Parse the command line; flags may appear anywhere, the first other token is the name. */
export const parseCreateSkillArgs = (args: string): CreateSkillArgs => {
  const tokens = args.trim().split(/\s+/).filter((token) => token !== '');
  if (tokens.length === 0) return { location: 'global', description: '', error: USAGE };
  let location: SkillLocation = 'global';
  const positional: string[] = [];
  for (const token of tokens) {
    if (token === '--project' || token === '-p') location = 'project';
    else if (token === '--global' || token === '-g') location = 'global';
    else positional.push(token);
  }
  const [name = '', ...descriptionWords] = positional;
  if (name === '') return { location, description: '', error: USAGE };
  if (!isValidSkillName(name)) {
    return {
      location,
      description: '',
      error: `✗ invalid skill name "${name}". Use 1–${MAX_NAME_LENGTH} lowercase letters, digits and single dashes (e.g. my-skill).`,
    };
  }
  return { name, location, description: descriptionWords.join(' ').trim() };
};

/**
 * Emit a YAML single-quoted scalar. The flat frontmatter parser leaves
 * backslashes literal in single quotes and decodes doubled quotes, so arbitrary
 * descriptions (Windows paths, apostrophes) round-trip without escape issues.
 */
const quoteYaml = (value: string): string => `'${value.replace(/'/g, "''")}'`;

export const renderSkillTemplate = (name: string, description: string): string => {
  const desc = description === '' ? DEFAULT_DESCRIPTION : description.slice(0, MAX_DESCRIPTION_LENGTH);
  const title = humanizeSkillName(name);
  return [
    '---',
    `name: ${name}`,
    `description: ${quoteYaml(desc)}`,
    '---',
    '',
    `# ${title}`,
    '',
    '## When to use',
    '',
    'TODO: describe the tasks or situations that should trigger this skill.',
    '',
    '## Instructions',
    '',
    'TODO: write the step-by-step guidance the agent should follow.',
    '',
    '## Resources',
    '',
    '- Add supporting files (templates, references, scripts) in this directory and link them here.',
    '',
  ].join('\n');
};

/** cwd is fixed on the session/created event; process.cwd() is the daemon's, not the session's. */
export const sessionCwd = (events: readonly SessionEvent[]): string | undefined => {
  const created = events.find((event) => event.type === 'session/created');
  return created?.type === 'session/created' && typeof created.cwd === 'string' ? created.cwd : undefined;
};

/** Separator-aware containment check (mirrors workspace-local's boundary helper). */
const isInside = (root: string, target: string): boolean => {
  const rel = relative(root, target);
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel));
};

const errnoCode = (error: unknown): string | undefined => (error as { code?: string } | null)?.code;

/**
 * Create each `segments` directory under the trusted, real `boundary`,
 * refusing symlinks and non-directories in the chain so a malicious repo can
 * not redirect the scaffold write outside the skills root.
 */
const ensureRealDir = async (boundary: string, segments: readonly string[]): Promise<string> => {
  await mkdir(boundary, { recursive: true });
  const realBoundary = await realpath(boundary);
  let current = realBoundary;
  for (const segment of segments) {
    const candidate = join(current, segment);
    try {
      const stat = await lstat(candidate);
      if (stat.isSymbolicLink()) throw new Error(`"${segment}" is a symlink; refusing to write through it`);
      if (!stat.isDirectory()) throw new Error(`"${segment}" exists and is not a directory`);
    } catch (error) {
      if (errnoCode(error) !== 'ENOENT') throw error;
      await mkdir(candidate);
    }
    current = candidate;
  }
  if (!isInside(realBoundary, current)) throw new Error('skills directory resolves outside its root');
  return current;
};

/**
 * Resolve and confine the target directory for a validated skill name. The
 * skills-root chain is created without following symlinks; an existing final
 * component that is a symlink or a regular file is rejected.
 */
export const resolveSkillDir = async (home: string, cwd: string | undefined, location: SkillLocation, name: string): Promise<string> => {
  if (!isValidSkillName(name)) throw new Error(`invalid skill name "${name}"`);
  const boundary = location === 'global' ? resolve(home) : resolve(await findGitRoot(cwd ?? process.cwd()));
  const rootSegments = location === 'global' ? [GLOBAL_SKILLS_DIR] : ['.agents', 'skills'];
  const realRoot = await ensureRealDir(boundary, rootSegments);
  const dir = join(realRoot, name);
  if (!isInside(realRoot, dir)) throw new Error(`invalid skill path "${name}"`);
  try {
    const stat = await lstat(dir);
    if (stat.isSymbolicLink()) throw new Error(`"${name}" is a symlink; refusing to write through it`);
    if (!stat.isDirectory()) throw new Error(`"${name}" exists and is not a directory`);
  } catch (error) {
    if (errnoCode(error) !== 'ENOENT') throw error;
  }
  return dir;
};

/** Create the skill directory and SKILL.md; an existing SKILL.md is never overwritten. */
export const scaffoldSkill = async (dir: string, name: string, description: string): Promise<void> => {
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'SKILL.md'), renderSkillTemplate(name, description), { flag: 'wx' });
};

const print = (text: string) => ({ actions: [{ type: 'print' as const, text }] });

/** The `/create-skill` command, bound to the plugin's unAgent home. */
export const createSkillCommand = (home: string): CommandDefinition => ({
  name: 'create-skill',
  description: 'Scaffold a new SKILL.md skill in the global or project skills directory',
  argumentHint: '<name> [--global|--project] [description]',
  selection: 'insert',
  async run(ctx) {
    const parsed = parseCreateSkillArgs(ctx.args);
    if (parsed.error !== undefined) return print(parsed.error);
    const name = parsed.name ?? '';
    const cwd = sessionCwd(ctx.session.events());
    if (parsed.location === 'project' && cwd === undefined) {
      return print('✗ could not determine this session\'s working directory; use the default global location instead.');
    }
    let dir: string;
    try {
      dir = await resolveSkillDir(home, cwd, parsed.location, name);
    } catch (error) {
      return print(`✗ could not resolve skill path: ${error instanceof Error ? error.message : String(error)}`);
    }
    try {
      await scaffoldSkill(dir, name, parsed.description);
    } catch (error) {
      if ((error as { code?: string } | null)?.code === 'EEXIST') {
        return print(`✗ ${join(dir, 'SKILL.md')} already exists; choose another name or remove the existing skill first.`);
      }
      return print(`✗ could not create skill "${name}": ${error instanceof Error ? error.message : String(error)}`);
    }
    const id = parsed.location === 'global' ? `user:${name}` : `project:${name}`;
    return print([
      `✓ Created ${parsed.location} skill "${name}" at ${dir}`,
      `  SKILL.md: ${join(dir, 'SKILL.md')}`,
      `  Edit the frontmatter description and instructions; the model loads it via the skill tool as ${id}.`,
      parsed.location === 'global'
        ? '  It is available in every session now; the /' + id + ' shortcut appears in new sessions.'
        : '  It is discovered for this project now; the /' + id + ' shortcut appears in new sessions.',
    ].join('\n'));
  },
});
