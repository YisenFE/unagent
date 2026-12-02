import { compaction } from '../src/index.ts';
import { validatorAjv } from '@unagent/plugin-validator-ajv';
import { FakeModel, say, testProfile } from '@unagent/testkit';
import { createKernel, type Kernel } from '@unagent/kernel';
import { afterEach, describe, expect, it } from 'vitest';

let kernel: Kernel | undefined;
afterEach(async () => {
  await kernel?.dispose();
  kernel = undefined;
});

const profile = (model: FakeModel) => {
  const { plugins } = testProfile({ model });
  return [
    ...plugins.filter((e) => e.plugin.name !== 'context-default' && e.plugin.name !== 'test-validator'),
    { plugin: validatorAjv },
    { plugin: compaction, config: { triggerRatio: 0.8, keepRecentTurns: 1 } },
  ];
};

describe('compaction plugin automatic salvage', () => {
  it('auto-compacts an over-limit session and the turn completes without a manual /compact', async () => {
    // Turn 1 produces a huge assistant text (~20k chars ≈ 5k tokens at char/4 plus JSON overhead).
    // Request order: turn1 call (big reply), turn2 call hits the 3000 guard → salvage summary (say #2)
    // → rebuilt turn2 call (say #3).
    const model = new FakeModel([
      say('a'.repeat(24_000)),
      say('AUTO-CHECKPOINT-SUMMARY'),
      say('continuing after auto compact'),
    ]);
    kernel = await createKernel({ plugins: profile(model), session: { maxContextTokens: 3000 } });
    const session = await kernel.sessions.create({ cwd: '/w' });

    const progress: string[] = [];
    session.subscribe((u) => {
      if (u.kind === 'compact') progress.push(u.progress.phase);
    });

    await session.submit('first task', 'test');
    await session.whenIdle();
    await session.submit('continue please', 'test');
    await session.whenIdle();

    const compactEvents = session.log.events.filter((e) => e.type === 'plugin/event' && e.name === 'compaction/applied');
    expect(compactEvents).toHaveLength(1);
    const payload = compactEvents[0]?.type === 'plugin/event' ? compactEvents[0].payload as Record<string, unknown> : {};
    expect(payload.model).toBe('fake');
    expect(progress).toContain('summarizing');
    expect(progress).toContain('done');

    const last = session.log.events.filter((e) => e.type === 'turn/completed').at(-1);
    expect(last).toMatchObject({ outcome: { status: 'completed' } });

    // The rebuilt request after salvage carries the summary instead of the huge first reply.
    const rebuilt = model.requests.at(-1);
    expect(JSON.stringify(rebuilt?.messages)).toContain('AUTO-CHECKPOINT-SUMMARY');
    expect(JSON.stringify(rebuilt?.messages)).not.toContain('a'.repeat(100));
  });
});
