import type { MenuView } from '@unagent/contracts';
import { createKernel, localPrincipal } from '@unagent/kernel';
import { FakeModel, callTool, eventsOfType, say, testProfile } from '@unagent/testkit';
import { describe, expect, it } from 'vitest';
import { fillTemplate, packagesLocal } from '../src/index.ts';
import { fixture } from './fixture.ts';

const me = localPrincipal('test');
const menuOf = (result: { actions: { type: string }[] }): MenuView => (result.actions[0] as unknown as { menu: MenuView }).menu;

describe('packages-local through the kernel', () => {
  it('installs from /plugin; the skill reaches the prompt and the tool, the command submits its prompt', async () => {
    const { home, market } = await fixture();
    const model = new FakeModel([say('before'), callTool('skill', { name: 'notes:summarize' }, 'c1'), say('done'), say('noted')]);
    const { plugins } = testProfile({ model });
    const kernel = await createKernel({ plugins: [...plugins, { plugin: packagesLocal, config: { home } }] });
    const session = await kernel.sessions.create({ cwd: '/w' });
    const run = (args: string) => kernel.bus.runCommand(me, session.id, 'plugin', args);

    expect(menuOf(await run('')).empty).toContain('No marketplaces yet');
    const added = menuOf(await run(`marketplace add ${market}`));
    expect(added.lines).toEqual(['✓ Added test-market (3 packages)']);
    expect(added.items.map((item) => item.label)).toEqual(['notes', 'lint', 'npm-thing']);
    expect(added.items[0]?.preview?.[0]).toBe('Note helpers');
    const details = menuOf(await run('details notes@test-market'));
    expect(details.title).toBe('notes');
    expect(details.lines).toContain('• skill notes:summarize — Summarizes notes.');
    expect(details.lines).toContain('• /notes:today <topic> — Notes for today');
    expect(details.lines).toContain('Not loaded here: hooks (not supported)');

    await session.submit('hi', 'test');
    await session.whenIdle();
    expect(model.requests[0]?.system ?? '').not.toContain('# Skills');
    expect(menuOf(await run('install notes@test-market')).lines?.[0]).toBe('✓ Installed; its skills and commands work now');
    await session.submit('summarize', 'test');
    await session.whenIdle();
    expect(model.requests[1]?.system).toContain('- notes:summarize: Summarizes notes.');
    const loaded = eventsOfType(session.log.events, 'tool/result').at(-1)?.result;
    expect(loaded).toMatchObject({ status: 'ok', output: expect.stringContaining('Summarize.') });

    expect(kernel.bus.listCommands(me, session.id).map((command) => command.name)).toEqual(expect.arrayContaining(['plugin', 'notes:today', 'notes:summarize']));
    await kernel.bus.runCommand(me, session.id, 'notes:today', 'release');
    await session.whenIdle();
    expect(eventsOfType(session.log.events, 'input/accepted').at(-1)?.text).toBe('Write notes about release.');

    await run('disable notes@test-market');
    expect(kernel.bus.listCommands(me, session.id).map((command) => command.name)).not.toContain('notes:today');
    await kernel.dispose();
  });

  it('fills command templates', () => {
    expect(fillTemplate('Fix $1 in $2', 'bug app.ts')).toBe('Fix bug in app.ts');
    expect(fillTemplate('Review the diff', 'carefully')).toBe('Review the diff\n\nARGUMENTS: carefully');
  });
});
