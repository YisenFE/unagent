import { join } from 'node:path';
import type { CommandDefinition, CommandRegistry } from '@unagent/contracts';
import { registerSkills, scanSkillConvention } from './project-skills.ts';
import type { Skill } from './scan.ts';

/**
 * User-global skills live under `<unAgent-home>/skills` (by default
 * `~/.unAgent/skills`). Unlike project skills they are not tied to a cwd or
 * Git root, so every session sees them. The `user:` id prefix keeps their
 * slash commands and skill-tool names in the same namespace as `project:` and
 * `<package>:<skill>` ids; if a package reuses the prefix, the local entry
 * wins on collision.
 */
export const GLOBAL_SKILLS_DIR = 'skills';

/** Absolute root of user-global skills for the plugin's unAgent home. */
export const globalSkillsRoot = (home: string): string => join(home, GLOBAL_SKILLS_DIR);

/** Scans `<home>/skills`: a direct SKILL.md or one folder per skill, which may be a symlink to a folder kept elsewhere. */
export const discoverGlobalSkills = async (home: string): Promise<Skill[]> =>
  scanSkillConvention(home, GLOBAL_SKILLS_DIR, 'user', { followLinks: true });

/** Registers user-global skills as session commands; failures are skipped. */
export const registerGlobalSkills = async (
  registry: CommandRegistry,
  home: string,
  toDefinition: (skill: Skill) => CommandDefinition,
): Promise<{ registered: number; skipped: number }> => {
  const skills = await discoverGlobalSkills(home).catch(() => [] as Skill[]);
  return registerSkills(registry, skills, toDefinition);
};
