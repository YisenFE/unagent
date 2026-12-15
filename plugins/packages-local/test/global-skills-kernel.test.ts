import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createKernel, localPrincipal } from '@unagent/kernel';
import { FakeModel, callTool, eventsOfType, say, testProfile } from '@unagent/testkit';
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

describe('global skills through the kernel', () => {
  it('exposes <home>/skills in commands, the prompt section and the skill tool', async () => {
    const home = await makeDir('ua-k-global-home-');
    const project = await makeDir('ua-k-global-project-');
    const skillDir = join(home, 'skills', 'global-one');
    await mkdir(skillDir, { recursive: true });
    await writeFile(join(skillDir, 'SKILL.md'), '---\nname: global-one\ndescription: A global skill\n---\n\n# Global one\nDo global things.\n');

    const model = new FakeModel([callTool('skill', { name: 'user:global-one' }, 'c1'), say('done')]);
    const { plugins } = testProfile({ model });
    const kernel = await createKernel({ plugins: [...plugins, { plugin: packagesLocal, config: { home } }] });
    const session = await kernel.sessions.create({ cwd: project });

    const names = kernel.bus.listCommands(me, session.id).map((command) => command.name);
    expect(names).toContain('user:global-one');
    expect(names).toContain('create-skill');

    await session.submit('use it', 'test');
    await session.whenIdle();
    expect(model.requests[0]?.system ?? '').toContain('- user:global-one: A global skill');
    const loaded = eventsOfType(session.log.events, 'tool/result').at(-1)?.result;
    expect(loaded).toMatchObject({ status: 'ok', output: expect.stringContaining('Do global things.') });

    await kernel.dispose();
  });

  it('runs /create-skill through the bus and writes into the global home', async () => {
    const home = await makeDir('ua-k-create-home-');
    const project = await makeDir('ua-k-create-project-');
    const model = new FakeModel([say('ok')]);
    const { plugins } = testProfile({ model });
    const kernel = await createKernel({ plugins: [...plugins, { plugin: packagesLocal, config: { home } }] });
    const session = await kernel.sessions.create({ cwd: project });

    const result = await kernel.bus.runCommand(me, session.id, 'create-skill', 'made-skill Helps with things');
    const text = result.actions.map((action) => ('text' in action ? action.text : '')).join('\n');
    expect(text).toContain('✓ Created global skill "made-skill"');
    await expect(readFile(join(home, 'skills', 'made-skill', 'SKILL.md'), 'utf8')).resolves.toContain('name: made-skill');

    await kernel.dispose();
  });
});
