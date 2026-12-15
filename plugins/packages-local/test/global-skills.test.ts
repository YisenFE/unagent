import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { discoverGlobalSkills, globalSkillsRoot, registerGlobalSkills } from '../src/global-skills.ts';
import { PackageManager } from '../src/manager.ts';
import { skillsForContext } from '../src/skills.ts';
import { skillCommandDefinition } from '../src/commands.ts';

const roots: string[] = [];
const makeRoot = async (prefix: string): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), prefix));
  roots.push(root);
  return root;
};
const writeSkill = async (dir: string, name: string, description: string): Promise<void> => {
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n`);
};

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('discoverGlobalSkills', () => {
  it('scans <home>/skills with one folder per skill and a direct SKILL.md', async () => {
    const home = await makeRoot('ua-global-home-');
    await writeSkill(join(home, 'skills', 'alpha'), 'alpha', 'Alpha skill');
    await writeSkill(join(home, 'skills', 'beta'), 'beta', 'Beta skill');
    await writeSkill(join(home, 'skills'), 'direct', 'Direct skill');

    const skills = await discoverGlobalSkills(home);
    expect(skills.map((s) => s.id).sort()).toEqual(['user:alpha', 'user:beta', 'user:direct']);
    const alpha = skills.find((s) => s.id === 'user:alpha');
    expect(alpha?.name).toBe('alpha');
    expect(alpha?.description).toBe('Alpha skill');
    expect(alpha?.dir).toBe(join(home, 'skills', 'alpha'));
  });

  it('returns an empty list when <home>/skills is missing', async () => {
    const home = await makeRoot('ua-global-empty-');
    expect(await discoverGlobalSkills(home)).toEqual([]);
    expect(globalSkillsRoot(home)).toBe(join(home, 'skills'));
  });

  it('registers each global skill as a user: command', async () => {
    const home = await makeRoot('ua-global-reg-');
    await writeSkill(join(home, 'skills', 'one'), 'one', 'One');
    const registered: string[] = [];
    const registry = {
      register(command: { name: string }) {
        registered.push(command.name);
        return () => {};
      },
    };
    const result = await registerGlobalSkills(registry as never, home, skillCommandDefinition);
    expect(result).toEqual({ registered: 1, skipped: 0 });
    expect(registered).toEqual(['user:one']);
  });
});

describe('skillsForContext scopes', () => {
  it('merges package, project and global skills; project precedes global for bare names', async () => {
    const home = await makeRoot('ua-merge-home-');
    const project = await makeRoot('ua-merge-project-');
    await writeSkill(join(home, 'skills', 'global-only'), 'global-only', 'Global');
    await writeSkill(join(project, '.agents', 'skills', 'shared'), 'shared', 'Project copy');
    await writeSkill(join(home, 'skills', 'shared'), 'shared', 'Global copy');

    const manager = new PackageManager(home);
    const skills = await skillsForContext(manager, project, home);
    expect(skills.map((s) => s.id)).toEqual(expect.arrayContaining([
      'project:shared',
      'user:global-only',
      'user:shared',
    ]));
    expect(skills).toHaveLength(3);
    // Bare-name lookup resolves to the more specific project skill.
    const bare = skills.find((s) => s.name === 'shared');
    expect(bare?.id).toBe('project:shared');
    expect(skills.findIndex((s) => s.id === 'project:shared')).toBeLessThan(skills.findIndex((s) => s.id === 'user:shared'));
  });

  it('works without a cwd (global skills still included)', async () => {
    const home = await makeRoot('ua-nocwd-home-');
    await writeSkill(join(home, 'skills', 'g'), 'g', 'G');
    const skills = await skillsForContext(new PackageManager(home), undefined, home);
    expect(skills.map((s) => s.id)).toEqual(['user:g']);
  });

  it('lets a local skill win an id that collides with a package prefix', async () => {
    const home = await makeRoot('ua-collision-home-');
    await writeSkill(join(home, 'skills', 'collide'), 'collide', 'Local skill');
    const packageSkill = { id: 'user:collide', name: 'collide', description: 'Package skill', dir: '/pkg' };
    const fakeManager = { enabled: async () => [{ components: { skills: [packageSkill] } }] };
    const skills = await skillsForContext(fakeManager as unknown as PackageManager, undefined, home);
    const matches = skills.filter((skill) => skill.id === 'user:collide');
    expect(matches).toHaveLength(1);
    expect(matches[0]?.description).toBe('Local skill');
  });
});
