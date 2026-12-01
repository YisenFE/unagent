import { describe, expect, it } from 'vitest';
import { groupMessages, planCompaction } from '../src/plan.ts';
import { latestCompaction } from '../src/project.ts';
import { LogBuilder } from './log-builder.ts';

const OPTIONS = { keepRecentTurns: 1, maxSourceChars: 10_000 };

describe('planCompaction', () => {
  it('refuses when no completed turn is older than the kept tail', () => {
    const log = new LogBuilder();
    log.turn(1);
    expect(planCompaction(log.events, null, OPTIONS)).toBeNull();
    expect(planCompaction(log.events, null, { keepRecentTurns: 4, maxSourceChars: 10_000 })).toBeNull();
  });

  it('covers completed turns before the last N and stops at a turn/completed seq', () => {
    const log = new LogBuilder();
    const end1 = log.turn(1);
    const end2 = log.turn(2);
    log.turn(3);

    const plan = planCompaction(log.events, null, OPTIONS);
    expect(plan).not.toBeNull();
    expect(plan?.throughSeq).toBe(end2);
    expect(plan?.keepRecentTurns).toBe(1);
    // Two covered turns → two user + two assistant messages.
    expect(plan?.sourceMessages).toHaveLength(4);
    expect(end1).toBeLessThan(end2);
  });

  it('chains from the previous anchor and only covers newer completed turns', () => {
    const log = new LogBuilder();
    const firstEnd = log.turn(1);
    log.compaction('first summary', firstEnd);
    log.turn(2);
    const end3 = log.turn(3);
    log.turn(4);

    const anchor = latestCompaction(log.events);
    const plan = planCompaction(log.events, anchor, OPTIONS);
    expect(plan?.throughSeq).toBe(end3);
    // Previous summary + turns 2 and 3 (4 derived messages).
    expect(plan?.sourceMessages).toHaveLength(5);
    expect(plan?.sourceMessages[0]).toMatchObject({ role: 'user' });
    expect(JSON.stringify(plan?.sourceMessages[0])).toContain('first summary');
  });

  it('drops whole oldest groups to fit the source budget', () => {
    const log = new LogBuilder();
    log.turn(1, `old-${'x'.repeat(3000)}`);
    log.turn(2, `new-${'y'.repeat(3000)}`);
    log.turn(3);

    const plan = planCompaction(log.events, null, { keepRecentTurns: 1, maxSourceChars: 2000 });
    expect(plan).not.toBeNull();
    expect(plan?.omittedGroups).toBeGreaterThan(0);
    // The newest covered group survives.
    expect(JSON.stringify(plan?.sourceMessages)).toContain('new-');
    expect(JSON.stringify(plan?.sourceMessages)).not.toContain('old-');
  });
});

describe('groupMessages', () => {
  it('starts a new group at each user message', () => {
    const groups = groupMessages([
      { role: 'user', content: 'u1' },
      { role: 'assistant', content: 'a1', toolCalls: [] },
      { role: 'user', content: 'u2' },
    ]);
    expect(groups).toHaveLength(2);
    expect(groups[0]).toHaveLength(2);
    expect(groups[1]).toHaveLength(1);
  });
});
