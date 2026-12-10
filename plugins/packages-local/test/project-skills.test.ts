import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { discoverProjectSkills, findGitRoot, registerProjectSkills } from '../src/project-skills.ts';
import { skillCommandDefinition } from '../src/commands.ts';

const roots: string[] = [];
const makeRoot = async (): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), 'ua-project-skills-'));
  roots.push(root);
  return root;
};
const writeSkill = async (dir: string, name: string, description: string, frontName?: string): Promise<void> => {
  await mkdir(dir, { recursive: true });
  const fm = '---\nname: ' + (frontName ?? name) + '\ndescription: ' + description + '\n---\n\n# ' + name + '\n';
  await writeFile(join(dir, 'SKILL.md'), fm);
};

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('discoverProjectSkills', () => {
  it('finds skills in skills/, .agents/skills and .claude/skills', async () => {
    const root = await makeRoot();
    await writeSkill(join(root, 'skills', 'baz'), 'baz', 'Baz skill');
    await writeSkill(join(root, '.agents', 'skills', 'bar'), 'bar', 'Bar skill');
    await writeSkill(join(root, '.claude', 'skills', 'foo'), 'foo', 'Foo skill');

    const skills = await discoverProjectSkills(root);
    const ids = skills.map((s) => s.id).sort();
    expect(ids).toEqual(['project:bar', 'project:baz', 'project:foo']);
    const foo = skills.find((s) => s.id === 'project:foo');
    expect(foo?.description).toBe('Foo skill');
    expect(foo?.dir).toBe(join(root, '.claude', 'skills', 'foo'));
  });

  it('finds repo-root skills when cwd is a subdirectory of a git repo', async () => {
    const root = await makeRoot();
    await mkdir(join(root, '.git'), { recursive: true });
    await writeSkill(join(root, '.agents', 'skills', 'root-skill'), 'root-skill', 'At root');
    const sub = join(root, 'packages', 'app');
    await mkdir(sub, { recursive: true });

    expect(await findGitRoot(sub)).toBe(root);
    const skills = await discoverProjectSkills(sub);
    expect(skills.map((s) => s.id)).toContain('project:root-skill');
  });

  it('de-duplicates the same skill discovered from git root and cwd or conventions', async () => {
    const root = await makeRoot();
    await writeSkill(join(root, 'skills', 'dup'), 'dup', 'Generic');
    await writeSkill(join(root, '.agents', 'skills', 'dup'), 'dup', 'Agents copy');

    const skills = await discoverProjectSkills(root);
    const dups = skills.filter((s) => s.id === 'project:dup');
    expect(dups).toHaveLength(1);
    // The first convention (skills/) wins.
    expect(dups[0]?.description).toBe('Generic');
  });

  it('returns an empty list when no skill directories exist', async () => {
    const root = await makeRoot();
    await mkdir(join(root, 'src'), { recursive: true });
    expect(await discoverProjectSkills(root)).toEqual([]);
  });

  it('registers each skill as a command and skips duplicates', async () => {
    const root = await makeRoot();
    await writeSkill(join(root, 'skills', 'one'), 'one', 'One');
    const registered: string[] = [];
    const registry = {
      register(command: { name: string }) {
        if (registered.includes(command.name)) throw new Error('duplicate');
        registered.push(command.name);
        return () => {};
      },
    };
    const result = await registerProjectSkills(registry as never, root, skillCommandDefinition);
    expect(result.registered).toBe(1);
    expect(registered).toEqual(['project:one']);
  });
});
