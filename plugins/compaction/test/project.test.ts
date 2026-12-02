import { describe, expect, it } from 'vitest';
import { capToolMessages, createProjectHistory, latestCompaction, projectHistory, summaryMessage } from '../src/project.ts';
import { LogBuilder } from './log-builder.ts';

describe('projectHistory', () => {
  it('equals full derivation before any compaction event', () => {
    const log = new LogBuilder();
    log.turn(1);
    log.turn(2);
    const messages = projectHistory(log.events);
    expect(messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
  });

  it('prepends the latest summary and derives only events after its boundary', () => {
    const log = new LogBuilder();
    const boundary = log.turn(1);
    log.turn(2);
    log.compaction('checkpoint-one', boundary);
    log.turn(3);

    const messages = projectHistory(log.events);
    expect(messages[0]).toEqual(summaryMessage('checkpoint-one'));
    // Turn 2 is covered by the boundary only when boundary is turn 1's end; here turn 2 stays.
    const userTexts = messages.filter((m) => m.role === 'user').map((m) => ('content' in m ? m.content : ''));
    expect(userTexts).toHaveLength(3);
    expect(userTexts[1]).toBe('question 2');
    expect(userTexts[2]).toBe('question 3');
  });

  it('uses the newest compaction event as the single anchor', () => {
    const log = new LogBuilder();
    const first = log.turn(1);
    log.compaction('old', first);
    const secondBoundary = log.turn(2);
    log.compaction('new', secondBoundary);
    log.turn(3);

    const anchor = latestCompaction(log.events);
    expect(anchor?.summary).toBe('new');
    expect(anchor?.throughSeq).toBe(secondBoundary);

    const messages = projectHistory(log.events);
    expect(messages).toHaveLength(3);
    expect(messages[0]).toEqual(summaryMessage('new'));
    expect(messages[1]).toMatchObject({ role: 'user', content: 'question 3' });
  });

  it('keeps every input/accepted so a queued input referenced later does not project as empty', () => {
    const log = new LogBuilder();
    // Input 2 is accepted during turn 1, but turn 1 only takes input 1.
    log.input(1);
    log.start(1);
    log.input(2, 'queued question');
    log.answer(1);
    const boundary = log.complete(1);
    log.start(2);
    log.answer(2);
    log.complete(2);
    log.compaction('s', boundary);

    const messages = projectHistory(log.events);
    // The boundary covers turn 1; input 2 must survive even though its seq is before the boundary.
    expect(messages).toContainEqual({ role: 'user', content: 'queued question' });
  });

  it('ignores malformed compaction payloads instead of throwing', () => {
    const log = new LogBuilder();
    log.turn(1);
    log.add('plugin/event', { plugin: 'compaction', name: 'compaction/applied', payload: { version: 9 }, modelVisible: true, ignorable: true });
    expect(latestCompaction(log.events)).toBeNull();
    expect(projectHistory(log.events)).toHaveLength(2);
  });
});

describe('capToolMessages / L0 projection cap', () => {
  it('head-tail caps only oversized tool messages and leaves others intact', () => {
    const long = 'a'.repeat(10_000);
    const capped = capToolMessages([
      { role: 'user', content: long },
      { role: 'tool', callId: 'c1' as never, content: long },
      { role: 'tool', callId: 'c2' as never, content: 'short' },
    ], 1000);
    expect(capped[0]).toMatchObject({ role: 'user', content: long });
    expect(capped[1]?.role).toBe('tool');
    expect((capped[1] as { content: string }).content.length).toBeLessThan(1200);
    expect((capped[1] as { content: string }).content).toContain('trimmed in projection');
    expect(capped[2]).toMatchObject({ content: 'short' });
  });

  it('createProjectHistory applies the configured tool cap without a compaction anchor', () => {
    const project = createProjectHistory({ maxToolResultChars: 100 });
    const log = new LogBuilder();
    log.turn(1);
    const events = [
      ...log.events,
      { seq: 99, type: 'tool/result', callId: 'c9', result: { status: 'ok', output: 'z'.repeat(5000) } },
    ] as never;
    const messages = project(events);
    const tool = messages.find((m) => m.role === 'tool');
    expect(tool?.role).toBe('tool');
    if (tool?.role === 'tool') expect(tool.content.length).toBeLessThan(400);
  });
});
