import type { ToolDefinition } from '@unagent/contracts';
import { MemorySessionStore } from '@unagent/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { createMemoryCommand } from '../src/command.ts';
import { resolveMemoryLocalConfig } from '../src/config.ts';
import { MemoryLocalStore } from '../src/memory-local-store.ts';
import { deriveProject } from '../src/project.ts';
import { createMemoryTools } from '../src/tools.ts';
import { createCommandContext, createExecContext, removeDir, tempDir } from './helpers.ts';

const dirs: string[] = [];

const setup = async () => {
  const cwdA = await tempDir('memory-project-a-');
  const cwdB = await tempDir('memory-project-b-');
  const dataDir = await tempDir('memory-access-data-');
  dirs.push(cwdA, cwdB, dataDir);
  const [projectA, projectB] = await Promise.all([deriveProject(cwdA), deriveProject(cwdB)]);
  const config = resolveMemoryLocalConfig({ dir: dataDir });
  const store = await MemoryLocalStore.open(config);
  const tools = createMemoryTools({ store, config });
  const command = createMemoryCommand({ store, config, sessionStore: new MemorySessionStore() });
  const getTool = (name: string): ToolDefinition => {
    const tool = tools.find((candidate) => candidate.name === name);
    if (!tool) throw new Error(`missing tool ${name}`);
    return tool;
  };
  const printed = (actions: { type: string; text?: string }[]): string =>
    actions.filter((action) => action.type === 'print').map((action) => action.text ?? '').join('\n');
  return { cwdA, cwdB, projectA, projectB, store, getTool, command, printed };
};

afterEach(async () => {
  await Promise.all(dirs.splice(0).map(removeDir));
});

describe('memory project authorization', () => {
  it('denies memory_read/memory_forget and /memory show|forget access to another project', async () => {
    const fixture = await setup();
    const entryB = await fixture.store.entries.create({
      scope: 'project',
      projectKey: fixture.projectB.projectKey,
      title: 'B-only deploy fact',
      body: 'project B secret infrastructure detail',
    });
    const userEntry = await fixture.store.entries.create({
      scope: 'user',
      title: 'Global preference',
      body: 'Use pnpm everywhere',
    });

    const ctxA = createExecContext(fixture.cwdA);
    const read = fixture.getTool('memory_read');
    const deniedRead = await read.execute({ id: entryB.id }, ctxA);
    expect(deniedRead).toMatchObject({ status: 'error', code: 'denied' });
    expect(JSON.stringify(deniedRead)).toMatch(/not found|denied/);
    expect((await fixture.store.entries.get(entryB.id)).useCount).toBe(0);

    // User entries remain visible from every project.
    await expect(read.execute({ id: userEntry.id }, ctxA)).resolves.toMatchObject({ status: 'ok' });

    const forget = fixture.getTool('memory_forget');
    const deniedForget = await forget.execute({ id: entryB.id }, ctxA);
    expect(deniedForget).toMatchObject({ status: 'error', code: 'denied' });
    expect((await fixture.store.entries.get(entryB.id)).status).toBe('active');

    // The owning project still has access.
    const ctxB = createExecContext(fixture.cwdB);
    await expect(read.execute({ id: entryB.id }, ctxB)).resolves.toMatchObject({ status: 'ok' });

    const showA = await fixture.command.run(createCommandContext(`show ${entryB.id}`, fixture.cwdA));
    expect(fixture.printed(showA.actions)).toMatch(/not found/);
    expect(fixture.printed(showA.actions)).not.toContain('B-only deploy fact');

    const forgetA = await fixture.command.run(createCommandContext(`forget ${entryB.id}`, fixture.cwdA));
    expect(fixture.printed(forgetA.actions)).toMatch(/not found/);
    expect((await fixture.store.entries.get(entryB.id)).status).toBe('active');

    const showUser = await fixture.command.run(createCommandContext(`show ${userEntry.id}`, fixture.cwdA));
    expect(fixture.printed(showUser.actions)).toContain('Global preference');
  });
});
