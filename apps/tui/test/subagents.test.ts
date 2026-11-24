import { projectSubagentProgress, type SessionEvent } from '@unagent/contracts';
import { describe, expect, it } from 'vitest';
import { createStyle } from '../src/style.ts';
import { SubagentTracker, formatElapsed, subagentRows } from '../src/subagents.ts';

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
    expect(projectSubagentProgress(working)).toMatchObject({
      task: 'write the report', tasks: 1, running: true, startedAt: 1_000, steps: 1, toolCalls: 1,
      activeTool: { name: 'write' }, pendingApprovals: 1, lastText: 'Reading the sources first.', tokens: 1_500,
    });
    const done = projectSubagentProgress([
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
    expect(rows[0]).toBe('subagents 1 working · 1 idle · the main agent closes them with agent_close');
    expect(rows[1]).toContain('● writer  waiting for approval 5s  1 step · 1 tool · 1.5k tok  ▸ write {"path":"a.md"}');
    expect(rows[2]).toBe('    task: write the report');
    expect(rows[3]).toContain('    ○ helper  starting');
    tracker.changed('closed', nested);
    tracker.changed('closed', ref);
    expect(subagentRows(tracker.list(), 6_000, style, 200)).toEqual([]);
    expect(formatElapsed(75_000)).toBe('1m15s');
    const labelled = new SubagentTracker();
    labelled.changed('opened', { ...ref, label: 'claude-opus-5-5 +web' });
    expect(subagentRows(labelled.list(), 0, style, 200)[1]).toContain('○ writer claude-opus-5-5 +web  starting');
  });
});
