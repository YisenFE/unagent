import { MemorySessionStore } from '@unagent/testkit';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createMemoryCommand } from '../src/command.ts';
import { parseMemoryArgs, USAGE } from '../src/command-support.ts';
import { resolveMemoryLocalConfig } from '../src/config.ts';
import { withFileLock } from '../src/locks.ts';
import { MemoryLocalStore } from '../src/memory-local-store.ts';
import { createCommandContext, removeDir, tempDir } from './helpers.ts';

const dirs: string[] = [];
const setup = async () => {
  const cwd = await tempDir('memory-command-cwd-');
  const dir = await tempDir('memory-command-data-');
  dirs.push(cwd, dir);
  const config = resolveMemoryLocalConfig({ dir });
  const store = await MemoryLocalStore.open(config);
  const sessionStore = new MemorySessionStore();
  const command = createMemoryCommand({ store, config, sessionStore });
  const run = async (args: string) => command.run(createCommandContext(args, cwd));
  return { cwd, dir, config, store, command, run };
};

afterEach(async () => {
  await Promise.all(dirs.splice(0).map(removeDir));
});

const printed = (actions: { type: string; text?: string }[]): string =>
  actions.filter((action) => action.type === 'print').map((action) => action.text ?? '').join('\n');

describe('/memory argument parser', () => {
  it('parses scopes, flags and recent count', () => {
    expect(parseMemoryArgs('add --user remember pnpm').user).toBe(true);
    expect(parseMemoryArgs('extract --recent 3').recent).toBe(3);
    expect(parseMemoryArgs('forget mem_x --purge').purge).toBe(true);
    expect(parseMemoryArgs('reset --yes').yes).toBe(true);
  });
});

describe('/memory command', () => {
  it('opens a menu with no args and prints usage for unknown commands', async () => {
    const fixture = await setup();
    const menu = await fixture.run('');
    expect(menu.actions.some((action) => action.type === 'menu')).toBe(true);
    const unknown = await fixture.run('frobnicate');
    expect(printed(unknown.actions)).toContain(USAGE);
  });

  it('adds, lists, shows, notes, changes mode and forgets entries', async () => {
    const fixture = await setup();
    const added = await fixture.run('add --user Use pnpm for all workspace scripts');
    expect(printed(added.actions)).toContain('saved mem_');
    const id = printed(added.actions).match(/mem_[A-Za-z0-9]+/)?.[0];
    if (!id) throw new Error('missing saved id');

    const list = await fixture.run('list --user');
    expect(printed(list.actions)).toContain(id);
    const show = await fixture.run(`show ${id}`);
    expect(printed(show.actions)).toContain('Use pnpm');
    const note = await fixture.run('note release notes live in git');
    expect(printed(note.actions)).toMatch(/saved (user )?note note_/);
    const projectNote = await fixture.run('note --project deploy checks belong to this repository');
    expect(printed(projectNote.actions)).toContain('saved project note');
    const savedNotes = await fixture.store.notes.list();
    expect(savedNotes.some((item) => item.scope === 'project' && item.text.includes('deploy checks'))).toBe(true);
    expect(savedNotes.some((item) => item.scope === 'user' && item.text.includes('release notes'))).toBe(true);

    const mode = await fixture.run('mode auto');
    expect(printed(mode.actions)).toContain('"auto" for this daemon session');
    expect(printed(mode.actions)).toContain('settings.toml to persist');
    expect(fixture.config.mode).toBe('auto');

    const forget = await fixture.run(`forget ${id}`);
    expect(printed(forget.actions)).toContain('archived');
  });

  it('approves and rejects proposal ids', async () => {
    const fixture = await setup();
    const proposal = await fixture.store.proposals.create({
      type: 'create',
      title: 'Command proposal',
      entry: { scope: 'user', title: 'From command', body: 'proposal body' },
    });
    const inbox = await fixture.run('inbox');
    expect(inbox.actions.some((action) => action.type === 'menu')).toBe(true);
    const approved = await fixture.run(`approve ${proposal.id}`);
    expect(printed(approved.actions)).toContain('approved');

    const rejectProposal = await fixture.store.proposals.create({ type: 'forget', title: 'No', targetId: (await fixture.store.entries.list())[0]?.id ?? 'mem_invalid' });
    const rejected = await fixture.run(`reject ${rejectProposal.id} not now`);
    expect(printed(rejected.actions)).toContain('rejected');
    expect(printed(rejected.actions)).toContain('not now');
  });

  it('lists jobs and resets only with --yes', async () => {
    const fixture = await setup();
    expect(printed((await fixture.run('jobs')).actions)).toContain('No memory jobs');
    const warned = await fixture.run('reset');
    expect(printed(warned.actions)).toContain('--yes');
    await fixture.store.notes.save('do not reset yet');
    const reset = await fixture.run('reset --yes');
    expect(printed(reset.actions)).toContain('reset');
    expect(await fixture.store.notes.list()).toHaveLength(0);
  });

  it('cleans atomic-write temporary files during reset', async () => {
    const fixture = await setup();
    const tempName = '.INDEX.md.stale-pid.deadbeef.tmp';
    await writeFile(join(fixture.dir, tempName), 'partial');
    const reset = await fixture.run('reset --yes');
    const output = printed(reset.actions);
    expect(output).toContain('Memory-local store reset');
    expect(output).toContain('1 temporary file(s) cleaned');
    expect(await fixture.store.fs.exists([tempName])).toBe(false);
  });

  it('does not reset while the maintenance lock is held', async () => {
    const fixture = await setup();
    await fixture.store.notes.save('must survive locked reset attempt');
    await withFileLock(fixture.store.fs, 'maintenance', async () => {
      const reset = await fixture.run('reset --yes');
      const output = printed(reset.actions);
      expect(output).toMatch(/reset failed|lock is held/);
      expect(await fixture.store.notes.list()).toHaveLength(1);
    });
  });
});
