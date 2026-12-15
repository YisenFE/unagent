import { mkdtemp, mkdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createSkillCommand, parseCreateSkillArgs, renderSkillTemplate } from '../src/create-skill.ts';
import { discoverGlobalSkills } from '../src/global-skills.ts';
import { parseFrontmatter } from '../src/frontmatter.ts';
import type { CommandContext } from '@unagent/contracts';

const roots: string[] = [];
const makeRoot = async (prefix: string): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), prefix));
  roots.push(root);
  return root;
};

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const runCommand = (home: string, args: string, cwd?: string) => {
  const command = createSkillCommand(home);
  const ctx = {
    sessionId: 's1',
    args,
    session: { events: () => (cwd === undefined ? [] : [{ type: 'session/created', cwd }]) },
  } as unknown as CommandContext;
  return command.run(ctx);
};
const printText = (result: { actions: { type: string; text?: string }[] }): string =>
  result.actions.map((action) => ('text' in action ? action.text ?? '' : '')).join('\n');

describe('parseCreateSkillArgs', () => {
  it('defaults to global and accepts a description', () => {
    expect(parseCreateSkillArgs('my-skill Release notes helper')).toMatchObject({
      name: 'my-skill',
      location: 'global',
      description: 'Release notes helper',
    });
  });

  it('parses --project and --global flags anywhere', () => {
    expect(parseCreateSkillArgs('my-skill --project')).toMatchObject({ location: 'project' });
    expect(parseCreateSkillArgs('--project my-skill')).toMatchObject({ name: 'my-skill', location: 'project' });
    expect(parseCreateSkillArgs('my-skill --global Does things')).toMatchObject({ location: 'global', description: 'Does things' });
  });

  it('rejects empty and non-kebab names', () => {
    expect(parseCreateSkillArgs('').error).toContain('usage');
    for (const bad of ['Bad', '../escape', 'a/b', 'under_score', '-leading', 'trailing-', 'a'.repeat(65)]) {
      expect(parseCreateSkillArgs(bad).error, bad).toBeTruthy();
    }
  });
});

describe('renderSkillTemplate', () => {
  it('emits parseable frontmatter with the name and quoted description', () => {
    const md = renderSkillTemplate('my-skill', 'A "quoted" description: yes');
    const { data } = parseFrontmatter(md);
    expect(data.name).toBe('my-skill');
    expect(data.description).toBe('A "quoted" description: yes');
    expect(md).toContain('# My Skill');
  });

  it('uses a placeholder description when none is given', () => {
    const md = renderSkillTemplate('plain', '');
    expect(parseFrontmatter(md).data.description).toContain('TODO');
  });

  it('round-trips backslashes and apostrophes in descriptions', () => {
    const md = renderSkillTemplate('win', "Path C:\\tools\\bin and O'Reilly");
    expect(parseFrontmatter(md).data.description).toBe("Path C:\\tools\\bin and O'Reilly");
  });
});

describe('create-skill command', () => {
  it('scaffolds a global skill under <home>/skills and discovers it', async () => {
    const home = await makeRoot('ua-create-home-');
    const result = await runCommand(home, 'release-notes Helps write release notes');
    const text = printText(result);
    expect(text).toContain('✓ Created global skill "release-notes"');
    expect(text).toContain(join(home, 'skills', 'release-notes', 'SKILL.md'));

    const file = join(home, 'skills', 'release-notes', 'SKILL.md');
    const raw = await readFile(file, 'utf8');
    expect(parseFrontmatter(raw).data).toMatchObject({ name: 'release-notes', description: 'Helps write release notes' });
    const found = await discoverGlobalSkills(home);
    expect(found.map((s) => s.id)).toContain('user:release-notes');
  });

  it('scaffolds a project skill under the git root .agents/skills', async () => {
    const home = await makeRoot('ua-create-home2-');
    const project = await makeRoot('ua-create-project-');
    await mkdir(join(project, '.git'), { recursive: true });
    const result = await runCommand(home, 'proj-skill --project', project);
    expect(printText(result)).toContain('✓ Created project skill "proj-skill"');
    const file = join(project, '.agents', 'skills', 'proj-skill', 'SKILL.md');
    await expect(readFile(file, 'utf8')).resolves.toContain('name: proj-skill');
  });

  it('prints usage for missing args and creates nothing', async () => {
    const home = await makeRoot('ua-create-usage-');
    const result = await runCommand(home, '');
    expect(printText(result)).toContain('usage:');
    await expect(readFile(join(home, 'skills')).catch(() => null)).resolves.toBeNull();
  });

  it('refuses an invalid name without writing', async () => {
    const home = await makeRoot('ua-create-bad-');
    const result = await runCommand(home, '../evil');
    expect(printText(result)).toContain('✗ invalid skill name');
  });

  it('never overwrites an existing SKILL.md', async () => {
    const home = await makeRoot('ua-create-exists-');
    const dir = join(home, 'skills', 'dup');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'SKILL.md'), '---\nname: dup\ndescription: original\n---\nkeep me\n');

    const result = await runCommand(home, 'dup A new description');
    expect(printText(result)).toContain('already exists');
    const raw = await readFile(join(dir, 'SKILL.md'), 'utf8');
    expect(raw).toContain('keep me');
    expect(raw).not.toContain('A new description');
  });

  it('creates nothing for an invalid name', async () => {
    const home = await makeRoot('ua-create-none-');
    const result = await runCommand(home, '../evil');
    expect(printText(result)).toContain('✗ invalid skill name');
    await expect(stat(join(home, 'skills'))).rejects.toThrow();
  });

  it('refuses a symlinked final skill directory (global)', async () => {
    const home = await makeRoot('ua-sym-home-');
    const outside = await makeRoot('ua-sym-out-');
    await mkdir(join(home, 'skills'), { recursive: true });
    await symlink(outside, join(home, 'skills', 'evil'));

    const result = await runCommand(home, 'evil');
    expect(printText(result)).toContain('symlink');
    await expect(readFile(join(outside, 'SKILL.md'), 'utf8')).rejects.toThrow();
  });

  it('refuses a symlinked skills root (global)', async () => {
    const home = await makeRoot('ua-sym-root-home-');
    const outside = await makeRoot('ua-sym-root-out-');
    await symlink(outside, join(home, 'skills'));

    const result = await runCommand(home, 'evil');
    expect(printText(result)).toContain('symlink');
    await expect(readFile(join(outside, 'evil', 'SKILL.md'), 'utf8')).rejects.toThrow();
  });

  it('refuses a symlinked .agents parent for project skills', async () => {
    const home = await makeRoot('ua-sym-proj-home-');
    const project = await makeRoot('ua-sym-proj-');
    const outside = await makeRoot('ua-sym-proj-out-');
    await mkdir(project, { recursive: true });
    await symlink(outside, join(project, '.agents'));

    const result = await runCommand(home, 'p-skill --project', project);
    expect(printText(result)).toContain('symlink');
    await expect(readFile(join(outside, 'skills', 'p-skill', 'SKILL.md'), 'utf8')).rejects.toThrow();
  });

  it('reports a regular file occupying the skill name', async () => {
    const home = await makeRoot('ua-file-home-');
    await mkdir(join(home, 'skills'), { recursive: true });
    await writeFile(join(home, 'skills', 'blocker'), 'not a directory');
    const result = await runCommand(home, 'blocker');
    expect(printText(result)).toContain('not a directory');
  });
});
