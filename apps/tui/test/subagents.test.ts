import { projectAgentProgress, type SessionEvent } from '@unagent/contracts';
import { describe, expect, it } from 'vitest';
import { createStyle } from '../src/style.ts';
import { SubagentTracker, formatElapsed, subagentRows } from '../src/subagents.ts';
import { AgentPicker } from '../src/agent-picker.ts';

const style = createStyle(false);
let seq = 0;
const ev = (body: Record<string, unknown>, at = 1_000): SessionEvent => ({ seq: (seq += 1), at, sessionId: 's1', ...body }) as unknown as SessionEvent;
const ref = { sessionId: 'child-1-aaaaaaaa' as never, name: 'writer', depth: 1, parentId: 'root' as never };

const working: SessionEvent[] = [
  ev({ type: 'input/accepted', inputId: 'i1', text: 'write the report', source: 'parent' }),
  ev({ type: 'turn/started', turnId: 't1', inputIds: ['i1'] }, 1_000),
  ev({ type: 'step/started', turnId: 't1', step: 1 }),
  ev({ type: 'model/usage', turnId: 't1', step: 1, usage: { input: 1_200, output: 300 } }),
  ev({ type: 'model/message', turnId: 't1', step: 1, partial: false, message: { text: 'Reading the sources first.', toolCalls: [] } }),
  ev({ type: 'tool/requested', turnId: 't1', callId: 'c1', name: 'write', args: { path: 'a.md' } }),
  ev({ type: 'approval/requested', requestId: 'r1', callId: 'c1', name: 'write', args: {}, risk: 'high', expiresAt: 0 }),
];

describe('subagent progress', () => {
  it('folds what a subagent is doing from its log', () => {
    expect(projectAgentProgress(working)).toMatchObject({
      task: 'write the report', tasks: 1, running: true, startedAt: 1_000, steps: 1, toolCalls: 1,
      activeTool: { name: 'write' }, pendingApprovals: 1, lastText: 'Reading the sources first.', tokens: 1_500,
    });
    const done = projectAgentProgress([
      ...working,
      ev({ type: 'approval/resolved', requestId: 'r1', callId: 'c1', decision: 'allow', scope: 'once', by: 'u' }),
      ev({ type: 'tool/result', callId: 'c1', result: { status: 'ok', output: 'ok' } }),
      ev({ type: 'model/message', turnId: 't1', step: 2, partial: false, message: { text: 'Report written.', toolCalls: [] } }),
      ev({ type: 'turn/completed', turnId: 't1', outcome: { status: 'completed' } }, 13_000),
    ]);
    expect(done).toMatchObject({ running: false, activeTool: null, pendingApprovals: 0, lastText: 'Report written.', outcome: 'completed', endedAt: 13_000 });
  });

  it('shows each open subagent with its state, activity and task under the status rows', () => {
    const tracker = new SubagentTracker();
    tracker.changed('opened', ref);
    for (const event of working) tracker.apply(ref, event);
    const nested = { sessionId: 'child-2' as never, name: 'helper', depth: 2, parentId: ref.sessionId };
    tracker.changed('opened', nested);
    const rows = subagentRows(tracker.list(), 6_000, style, 200);
    expect(rows[0]).toBe('agents 1 working · 1 idle · ↓ on an empty line to pick one');
    expect(rows[1]).toContain('● writer  [subagent]  waiting for approval 5s  1 step · 1 tool · 1.5k tok  ▸ write {"path":"a.md"}');
    // An agent started by another agent is indented under it.
    expect(rows[2]).toMatch(/^ {4}○ helper {2}\[subagent\] {2}starting/);
    // With the picker open: a main row first, and the selected agent's task under it.
    const open = subagentRows(tracker.list(), 6_000, style, 200, { active: true, selected: 1, offset: 0, current: 'main' });
    expect(open[0]).toContain('↑/↓ choose · Enter show · Esc close');
    expect(open[1]).toBe('  main (viewing)');
    expect(open[2]).toContain('❯ ● writer');
    expect(open[3]).toBe('      task: write the report');
    tracker.changed('closed', nested);
    tracker.changed('closed', ref);
    expect(subagentRows(tracker.list(), 6_000, style, 200)).toEqual([]);
    expect(formatElapsed(75_000)).toBe('1m15s');
    const labelled = new SubagentTracker();
    labelled.changed('opened', { ...ref, label: 'claude-opus-5-5 +web' });
    labelled.changed('opened', { ...ref, sessionId: 'c3' as never, name: 'researcher', kind: 'agent', label: 'gpt +web' });
    expect(subagentRows(labelled.list(), 0, style, 200)[1]).toContain('○ writer  [subagent]  claude-opus-5-5 +web  starting');
    expect(subagentRows(labelled.list(), 0, style, 200)[2]).toContain('○ researcher  [agent]  gpt +web  starting');
  });

  it('shows at most four agents and scrolls the window with the selection', () => {
    const tracker = new SubagentTracker();
    for (let index = 1; index <= 6; index += 1) tracker.changed('opened', { sessionId: `s${index}` as never, name: `a${index}`, depth: 1, parentId: 'root' as never });
    const names = (rows: string[]): string[] => rows.flatMap((row) => /(a\d)\s/.exec(row)?.[1] ?? []);
    const closed = subagentRows(tracker.list(), 0, style, 200);
    expect(names(closed)).toEqual(['a1', 'a2', 'a3', 'a4']);
    expect(closed.at(-1)).toBe('  ↓ 2 more');
    const picker = new AgentPicker();
    picker.open(tracker.list(), 'main');
    for (let step = 0; step < 5; step += 1) picker.move(1, 6);
    expect(picker.selected).toBe(6);
    const scrolled = subagentRows(tracker.list(), 0, style, 200, { active: true, selected: picker.selected, offset: picker.offset, current: 'main' });
    expect(names(scrolled)).toEqual(['a3', 'a4', 'a5', 'a6']);
    expect(scrolled).toContain('  ↑ 2 more');
    expect(picker.choice(tracker.list()).view).toBe('s6');
    picker.move(-1, 6);
    for (let step = 0; step < 6; step += 1) picker.move(-1, 6);
    expect(picker.choice(tracker.list())).toEqual({ view: 'main', entry: null });
  });
});
