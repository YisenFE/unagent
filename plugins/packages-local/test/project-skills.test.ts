import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ExecContext } from '@unagent/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import { discoverGlobalSkills } from '../src/global-skills.ts';
import type { PackageManager } from '../src/manager.ts';
import { discoverProjectSkills, scanSkillConvention } from '../src/project-skills.ts';
import { createSkillTool } from '../src/skills.ts';

const roots: string[] = [];

const makeRoot = async (): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), 'unagent-skills-'));
  roots.push(dir);
  return dir;
};

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const skillMarkdown = (name: string, description = `Skill ${name}.`): string =>
  `---\nname: ${name}\ndescription: ${description}\n---\n# ${name}\n`;

const writeSkill = async (dir: string, name: string): Promise<void> => {
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'SKILL.md'), skillMarkdown(name));
};

const skillIds = async (cwd: string): Promise<string[]> =>
  (await discoverProjectSkills(cwd)).map((skill) => skill.id);

describe('user-global skills symlinks', () => {
  it('discovers a skill folder reached through a symlinked child', async () => {
    const home = await makeRoot();
    const outside = await makeRoot();
    await writeSkill(join(outside, 'global-real'), 'global-link-skill');
    await mkdir(join(home, 'skills'), { recursive: true });
    await symlink(join(outside, 'global-real'), join(home, 'skills', 'global-link'));

    const skills = await discoverGlobalSkills(home);

    expect(skills.map((skill) => skill.id)).toContain('user:global-link-skill');
    expect(skills[0]?.dir).toBe(join(home, 'skills', 'global-link'));
  });

  it('skips broken and file symlinks without throwing', async () => {
    const home = await makeRoot();
    const outside = await makeRoot();
    await writeFile(join(outside, 'a-file.md'), 'not a skill');
    await mkdir(join(home, 'skills'), { recursive: true });
    await symlink(join(home, 'skills', 'missing-target'), join(home, 'skills', 'broken'));
    await symlink(join(outside, 'a-file.md'), join(home, 'skills', 'file-link'));

    await expect(discoverGlobalSkills(home)).resolves.toEqual([]);
  });

  it('keeps readInside confinement for a symlinked global skill', async () => {
    const home = await makeRoot();
    const outside = await makeRoot();
    await writeSkill(join(outside, 'away-real'), 'away-skill');
    await mkdir(join(outside, 'away-real', 'references'), { recursive: true });
    await writeFile(join(outside, 'away-real', 'references', 'note.md'), 'inside note');
    await writeFile(join(outside, 'secret.txt'), 'TOP SECRET');
    // A link inside the skill folder that leads outside the real skill dir.
    await symlink('../secret.txt', join(outside, 'away-real', 'leak.txt'));
    await mkdir(join(home, 'skills'), { recursive: true });
    await symlink(join(outside, 'away-real'), join(home, 'skills', 'away-link'));

    const manager = { enabled: async () => [] } as unknown as PackageManager;
    const tool = createSkillTool(manager, home);
    const ctx = { sessionId: 'sess', cwd: await makeRoot() } as unknown as ExecContext;

    const body = await tool.execute({ name: 'user:away-skill' }, ctx);
    expect(body.status).toBe('ok');

    const bundled = await tool.execute({ name: 'user:away-skill', file: 'references/note.md' }, ctx);
    expect(bundled.status).toBe('ok');
    if (bundled.status === 'ok') expect(bundled.output).toContain('inside note');

    const escape = await tool.execute({ name: 'user:away-skill', file: 'leak.txt' }, ctx);
    expect(escape.status).toBe('error');
    if (escape.status === 'error') expect(escape.message).toMatch(/outside the skill/);
  });
});

describe('project skills symlink boundary', () => {
  it('discovers real skills in all three convention roots', async () => {
    const project = await makeRoot();
    await writeSkill(join(project, 'skills', 'plain'), 'plain-skill');
    await writeSkill(join(project, '.agents', 'skills', 'agents'), 'agents-skill');
    await writeSkill(join(project, '.claude', 'skills', 'claude'), 'claude-skill');

    const ids = await skillIds(project);

    expect(ids).toEqual(expect.arrayContaining(['project:plain-skill', 'project:agents-skill', 'project:claude-skill']));
  });

  it('skips symlinked direct child skill folders', async () => {
    const project = await makeRoot();
    const outside = await makeRoot();
    await writeSkill(join(project, 'skills', 'real'), 'real-skill');
    await writeSkill(join(outside, 'outside-real'), 'outside-skill');
    await symlink(join(outside, 'outside-real'), join(project, 'skills', 'linked'));

    const ids = await skillIds(project);

    expect(ids).toContain('project:real-skill');
    expect(ids).not.toContain('project:outside-skill');
  });

  it('rejects a symlinked skills root pointing outside the project', async () => {
    const project = await makeRoot();
    const outside = await makeRoot();
    await writeSkill(join(outside, 'skills', 'rooted'), 'rooted-skill');
    await symlink(join(outside, 'skills'), join(project, 'skills'));

    await expect(skillIds(project)).resolves.toEqual([]);
    await expect(scanSkillConvention(project, 'skills', 'project', { confineRoot: true })).resolves.toEqual([]);
  });

  it.each([
    { entry: '.agents/skills', linkName: '.agents', skill: 'agents-parent' },
    { entry: '.claude/skills', linkName: '.claude', skill: 'claude-parent' },
  ])('rejects a symlinked parent chain for $entry', async ({ entry, linkName, skill }) => {
    const project = await makeRoot();
    const outside = await makeRoot();
    await writeSkill(join(outside, linkName, 'skills', skill), skill);
    await symlink(join(outside, linkName), join(project, linkName));

    const ids = await skillIds(project);

    expect(ids).not.toContain(`project:${skill}`);
    expect(await scanSkillConvention(project, entry, 'project', { confineRoot: true })).toEqual([]);
  });

  it('rejects a symlinked nested convention root itself', async () => {
    const project = await makeRoot();
    const outside = await makeRoot();
    await mkdir(join(project, '.agents'), { recursive: true });
    await writeSkill(join(outside, 'skills', 'nested-root'), 'nested-root-skill');
    await symlink(join(outside, 'skills'), join(project, '.agents', 'skills'));

    const ids = await skillIds(project);

    expect(ids).not.toContain('project:nested-root-skill');
  });

  it('rejects a root or parent symlink whose target is outside even via realpath', async () => {
    const project = await makeRoot();
    const outside = await makeRoot();
    const decoy = await makeRoot();
    await writeSkill(join(decoy, 'skills', 'decoy'), 'decoy-skill');
    // `outside/skills` is itself a symlink chain that ultimately leaves the
    // project; the direct root link target is already outside.
    await symlink(join(decoy, 'skills'), join(outside, 'skills'));
    await symlink(join(outside, 'skills'), join(project, 'skills'));

    await expect(skillIds(project)).resolves.toEqual([]);
  });

  it('skips broken symlinks at the root, parent chain and children', async () => {
    const project = await makeRoot();
    const missingRoot = join(project, 'does-not-exist');
    await symlink(missingRoot, join(project, 'skills'));
    await symlink(join(project, 'missing-agents'), join(project, '.agents'));

    // A healthy convention still scans when another root is fine, and a
    // broken child link inside it is skipped.
    await writeSkill(join(project, '.claude', 'skills', 'healthy'), 'healthy-skill');
    await symlink(join(project, '.claude', 'skills', 'ghost-missing'), join(project, '.claude', 'skills', 'ghost'));

    const ids = await skillIds(project);

    expect(ids).toEqual(['project:healthy-skill']);
  });

  it('skips file symlinks at the root and among children', async () => {
    const project = await makeRoot();
    const outside = await makeRoot();
    await writeFile(join(project, 'notes.md'), '# notes');
    await writeFile(join(outside, 'outside.md'), 'outside file');
    await writeSkill(join(project, 'skills', 'real'), 'real-skill');
    // Root is a file symlink pointing inside the project: not a directory.
    await symlink(join(project, 'notes.md'), join(project, 'file-root'));
    // A file symlink as a direct child of a real convention dir.
    await symlink(join(outside, 'outside.md'), join(project, 'skills', 'file-link.md'));

    const viaRootFile = await scanSkillConvention(project, 'file-root', 'project', { confineRoot: true });
    expect(viaRootFile).toEqual([]);

    const ids = await skillIds(project);
    expect(ids).toEqual(['project:real-skill']);
  });

  it('enforces the boundary for a direct default project-style scan', async () => {
    const project = await makeRoot();
    const outside = await makeRoot();
    await writeSkill(join(outside, 'skills', 'default-root'), 'default-root-skill');
    await symlink(join(outside, 'skills'), join(project, 'skills'));

    await expect(scanSkillConvention(project, 'skills', 'project')).resolves.toEqual([]);
  });

  it('still scans a host root (entry ".") under the default boundary', async () => {
    const host = await makeRoot();
    await writeSkill(join(host, 'host-skill'), 'host-skill');

    const skills = await scanSkillConvention(host, '.', 'host');

    expect(skills.map((skill) => skill.id)).toContain('host:host-skill');
  });

  it('keeps root links open when followLinks is set (user-global semantics)', async () => {
    const home = await makeRoot();
    const outside = await makeRoot();
    await writeSkill(join(outside, 'skills', 'global-root-link'), 'global-root-link-skill');
    await symlink(join(outside, 'skills'), join(home, 'skills'));

    const skills = await scanSkillConvention(home, 'skills', 'user', { followLinks: true });

    expect(skills.map((skill) => skill.id)).toContain('user:global-root-link-skill');
  });
});
