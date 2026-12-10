import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createKernel, localPrincipal } from '@unagent/kernel';
import { FakeModel, say, testProfile } from '@unagent/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { packagesLocal } from '../src/index.ts';

const me = localPrincipal('test');
const dirs: string[] = [];
const makeDir = async (prefix: string): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
};

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('project skills through the kernel', () => {
  it('registers project skills as session commands for the cwd and runs them', async () => {
    const home = await makeDir('ua-pkg-home-');
    const project = await makeDir('ua-project-');
    const skillDir = join(project, '.agents', 'skills', 'proj-skill');
    await mkdir(skillDir, { recursive: true });
    await writeFile(
      join(skillDir, 'SKILL.md'),
      '---\nname: proj-skill\ndescription: A project skill\n---\n\n# Proj skill\nDo the thing.\n',
    );

    const model = new FakeModel([say('done')]);
    const { plugins } = testProfile({ model });
    const kernel = await createKernel({ plugins: [...plugins, { plugin: packagesLocal, config: { home } }] });
    const session = await kernel.sessions.create({ cwd: project });

    const names = kernel.bus.listCommands(me, session.id).map((command) => command.name);
    expect(names).toContain('project:proj-skill');

    await kernel.bus.runCommand(me, session.id, 'project:proj-skill', 'focus');
    await session.whenIdle();
    const inputs = session.log.events.filter((event) => event.type === 'input/accepted');
    expect(inputs.at(-1)?.type).toBe('input/accepted');
    const lastText = (inputs.at(-1) as { text?: string } | undefined)?.text ?? '';
    expect(lastText).toContain('project:proj-skill');
    expect(lastText).toContain('focus');

    await kernel.dispose();
  });

  it('does not expose one project skills to another session cwd', async () => {
    const home = await makeDir('ua-pkg-home-');
    const projectA = await makeDir('ua-project-a-');
    const projectB = await makeDir('ua-project-b-');
    const skillDir = join(projectA, 'skills', 'only-a');
    await mkdir(skillDir, { recursive: true });
    await writeFile(join(skillDir, 'SKILL.md'), '---\nname: only-a\ndescription: Only in A\n---\n');

    const model = new FakeModel([say('ok')]);
    const { plugins } = testProfile({ model });
    const kernel = await createKernel({ plugins: [...plugins, { plugin: packagesLocal, config: { home } }] });
    const sessionA = await kernel.sessions.create({ cwd: projectA });
    const sessionB = await kernel.sessions.create({ cwd: projectB });

    expect(kernel.bus.listCommands(me, sessionA.id).map((c) => c.name)).toContain('project:only-a');
    expect(kernel.bus.listCommands(me, sessionB.id).map((c) => c.name)).not.toContain('project:only-a');

    await kernel.dispose();
  });
});
