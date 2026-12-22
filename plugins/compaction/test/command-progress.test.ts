import type { CompactProgress } from '@unagent/contracts';
import { createKernel, localPrincipal, type Kernel, type SessionUpdate } from '@unagent/kernel';
import { FakeModel, say, testProfile } from '@unagent/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { compaction } from '../src/index.ts';

let kernel: Kernel | undefined;
afterEach(async () => {
  await kernel?.dispose();
  kernel = undefined;
});

/** Five short turns, then the /compact summary call. */
const start = async (): Promise<{ kernel: Kernel; session: Awaited<ReturnType<Kernel['sessions']['create']>> }> => {
  const model = new FakeModel([
    say('answer one'), say('answer two'), say('answer three'), say('answer four'), say('answer five'),
    say('SUMMARY'),
  ]);
  const plugins = testProfile({ model }).plugins.filter((entry) => entry.plugin.name !== 'context-default');
  kernel = await createKernel({ plugins: [...plugins, { plugin: compaction }], session: { maxContextTokens: 12_000 } });
  const session = await kernel.sessions.create({ cwd: '/w' });
  return { kernel, session };
};

describe('/compact progress over the command bus', () => {
  it('publishes start/summarizing/done with observable tokens and no turn id', async () => {
    const { kernel: k, session } = await start();
    for (let n = 0; n < 5; n += 1) {
      await session.submit(`question ${n + 1}`, 'test');
      await session.whenIdle();
    }

    const updates: SessionUpdate[] = [];
    const progress: CompactProgress[] = [];
    session.subscribe((update) => {
      updates.push(update);
      if (update.kind === 'compact') progress.push(update.progress);
    });

    const result = await k.bus.runCommand(localPrincipal('user'), session.id, 'compact', '');
    const action = result.actions[0];
    expect(action?.type).toBe('print');
    if (action?.type === 'print') expect(action.text).toContain('compacted through event');

    const compactUpdates = updates.filter((u): u is Extract<SessionUpdate, { kind: 'compact' }> => u.kind === 'compact');
    expect(compactUpdates.length).toBeGreaterThanOrEqual(3);
    // Slash-command progress is not tied to a turn.
    expect(compactUpdates.every((u) => u.turnId === undefined)).toBe(true);
    expect(progress.map((p) => p.phase)).toEqual(expect.arrayContaining(['start', 'summarizing', 'done']));
    expect(progress[0]?.sourceTokens).toBeGreaterThan(0);
    expect(progress.some((p) => (p.outputTokens ?? 0) > 0)).toBe(true);
    expect(progress.at(-1)?.phase).toBe('done');
  });

  it('reports failed progress and returns an empty-summary cancellation without appending', async () => {
    // Empty summary reply: the command reports failed and keeps the log unchanged.
    const model = new FakeModel([
      say('answer one'), say('answer two'), say('answer three'), say('answer four'), say('answer five'),
      say('   '),
    ]);
    const plugins = testProfile({ model }).plugins.filter((entry) => entry.plugin.name !== 'context-default');
    kernel = await createKernel({ plugins: [...plugins, { plugin: compaction }], session: { maxContextTokens: 12_000 } });
    const session = await kernel.sessions.create({ cwd: '/w' });
    for (let n = 0; n < 5; n += 1) {
      await session.submit(`q ${n + 1}`, 'test');
      await session.whenIdle();
    }
    const before = session.log.events.filter((e) => e.type === 'plugin/event' && e.name === 'compaction/applied').length;
    const progress: CompactProgress[] = [];
    session.subscribe((u) => {
      if (u.kind === 'compact') progress.push(u.progress);
    });
    const result = await kernel.bus.runCommand(localPrincipal('user'), session.id, 'compact', '');
    expect(result.actions[0]).toMatchObject({ type: 'print' });
    expect(progress.at(-1)?.phase).toBe('failed');
    const after = session.log.events.filter((e) => e.type === 'plugin/event' && e.name === 'compaction/applied').length;
    expect(after).toBe(before);
  });
});
