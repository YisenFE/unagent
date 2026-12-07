import { PassThrough } from 'node:stream';
import { projectAgentProgress, type SessionEvent } from '@unagent/contracts';
import { describe, expect, it } from 'vitest';
import { ApprovalQueue } from '../src/approvals.ts';
import { UserInputQueue } from '../src/user-inputs.ts';
import { AgentNavigator } from '../src/agent-nav.ts';
import { AgentPicker } from '../src/agent-picker.ts';
import { Screen } from '../src/screen.ts';
import { createStyle } from '../src/style.ts';
import { SubagentFeed } from '../src/subagent-feed.ts';
import { SubagentTracker, agentCounts, formatElapsed, subagentRows, type PanelState, type SubagentEntry } from '../src/subagents.ts';
import { displayWidth } from '../src/text.ts';
import { ViewManager } from '../src/views.ts';

const style = createStyle(false);
let seq = 0;
const ev = (body: Record<string, unknown>, at = 1_000): SessionEvent => ({ seq: (seq += 1), at, sessionId: 's1', ...body }) as unknown as SessionEvent;
const ref = { sessionId: 'child-1-aaaaaaaa' as never, name: 'writer', depth: 1, parentId: 'root' as never };
const nested = { sessionId: 'child-2' as never, name: 'helper', depth: 2, parentId: ref.sessionId };
const peer = { sessionId: 'child-3' as never, name: 'researcher', depth: 1, parentId: 'root' as never, kind: 'agent' as const, label: 'gpt +web' };

const working: SessionEvent[] = [
  ev({ type: 'input/accepted', inputId: 'i1', text: 'write the report', source: 'parent' }),
  ev({ type: 'turn/started', turnId: 't1', inputIds: ['i1'] }, 1_000),
  ev({ type: 'step/started', turnId: 't1', step: 1 }),
  ev({ type: 'model/usage', turnId: 't1', step: 1, usage: { input: 1_200, output: 300 } }),
  ev({ type: 'model/message', turnId: 't1', step: 1, partial: false, message: { text: 'Reading the sources first.', toolCalls: [] } }),
  ev({ type: 'tool/requested', turnId: 't1', callId: 'c1', name: 'write', args: { path: 'a.md' } }),
  ev({ type: 'approval/requested', requestId: 'r1', callId: 'c1', name: 'write', args: {}, risk: 'high', expiresAt: 0 }),
];

/** A tracker with the working subagent "writer", "helper" nested under it, and the collaborating agent "researcher". */
const tracked = (): SubagentTracker => {
  const tracker = new SubagentTracker();
  tracker.changed('opened', ref);
  for (const event of working) tracker.apply(ref, event);
  tracker.changed('opened', nested);
  tracker.changed('opened', peer);
  tracker.apply(peer, ev({ type: 'turn/started', turnId: 't9', inputIds: [] }, 1_000));
  return tracker;
};

/** A panel state as the TUI would build it, with the per-tab counts of `entries`. */
const state = (entries: readonly SubagentEntry[], over: Partial<PanelState> = {}): PanelState => ({
  active: false, selected: 0, offset: 0, current: 'main', tab: 'subagents', counts: agentCounts(entries), ...over,
});

const BOX_MAX = 110;
const boxWidth = (width: number): number => Math.min(width, BOX_MAX);
const top = (width = 100): string => `╭${'─'.repeat(boxWidth(width) - 2)}╮`;
const bottom = (width = 100): string => `╰${'─'.repeat(boxWidth(width) - 2)}╯`;
const rule = (width = 100): string => `├${'─'.repeat(boxWidth(width) - 2)}┤`;
/** One framed row: a border, a space, the content padded to the body width, a space, a border. */
const boxed = (content: string, width = 100): string => `│ ${content.padEnd(boxWidth(width) - 4)} │`;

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
    expect(formatElapsed(75_000)).toBe('1m15s');
  });
});

describe('agents panel', () => {
  it('is a box like the model menu: borders, a title with the working count, tabs and a rule', () => {
    const entries = tracked().list();
    // Wide enough that the whole agent row fits; a narrow box cuts it instead of overflowing.
    const rows = subagentRows(entries, 6_000, style, 200);
    expect(rows[0]).toBe(top(200));
    expect(rows.at(-1)).toBe(bottom(200));
    expect(rows[1]).toBe(boxed('agents · 2 working · 1 idle', 200));
    // The active tab carries its own counts, the other one is gray; an empty tab shows only its count.
    expect(rows[2]).toContain('[ subagents 2 · 1 working ]   [ agents 1 · 1 working ]');
    expect(rows[3]).toBe(rule(200));
    expect(rows[4]).toContain('● writer  [subagent]  waiting for approval 5s  1 step · 1 tool · 1.5k tok  ▸ write {"path":"a.md"}');
    // An agent started by another agent is indented under it.
    expect(rows[5]).toMatch(/^│ {5}○ helper {2}\[subagent\] {2}starting/);
    // A rule, the hints and the closing border end the box.
    expect(rows.at(-3)).toBe(rule(200));
    expect(rows.at(-2)).toContain('↓ on an empty line to pick an agent');
    for (const line of rows) expect(displayWidth(line)).toBeLessThanOrEqual(200);
  });

  it('draws the active tab on the selection chip and the other one gray', () => {
    const colored = createStyle(true);
    const entries = tracked().list();
    const tabs = subagentRows(entries, 6_000, colored, 100)[2] ?? '';
    // The active chip uses the shared selection background; the inactive label is gray.
    expect(tabs).toContain('\u001b[48;5;24m');
    expect(tabs).toContain('\u001b[90m');
    expect(tabs).toContain('subagents 2 · 1 working');
    expect(tabs).toContain('agents 1 · 1 working');
  });

  it('shows the main row and the selected task while the picker is open', () => {
    const entries = tracked().list();
    const open = subagentRows(entries, 6_000, style, 100, state(entries, { active: true, selected: 1 }));
    expect(open[1]).toBe(boxed('agents · 2 working · 1 idle'));
    expect(open[4]).toBe(boxed('  main (viewing)'));
    expect(open[5]).toContain('❯ ● writer');
    expect(open[6]).toBe(boxed('      task: write the report'));
    expect(open.at(-2)).toContain('↑/↓ choose · ←/→ tab · Enter show · Esc close');
    // The main view is only listed when there is an agent view to leave.
    const away = subagentRows(entries, 6_000, style, 100, state(entries, { current: peer.sessionId }));
    expect(away[4]).toBe(boxed('  main'));
    const viewing = subagentRows(entries, 6_000, style, 100, state(entries, { current: peer.sessionId, tab: 'agents' }));
    expect(viewing.join('\n')).toContain('(viewing)');
  });

  it('lists only the active tab and switches tabs left and right', () => {
    const entries = tracked().list();
    const picker = new AgentPicker();
    picker.open(entries, 'main');
    expect(picker.tab).toBe('subagents');
    expect(picker.selected).toBe(1);
    const subagents = subagentRows(entries, 6_000, style, 100, state(entries, { active: true, selected: picker.selected, offset: picker.offset, tab: picker.tab })).join('\n');
    expect(subagents).toContain('writer');
    expect(subagents).toContain('helper');
    expect(subagents).not.toContain('researcher');
    // Right: the collaborating agents tab, with the selection clamped to its single agent.
    picker.switchTab(1, entries);
    expect(picker.tab).toBe('agents');
    expect(picker.selected).toBe(1);
    const agents = subagentRows(entries, 6_000, style, 100, state(entries, { active: true, selected: picker.selected, offset: picker.offset, tab: picker.tab })).join('\n');
    expect(agents).toContain('researcher');
    expect(agents).not.toContain('writer');
    expect(agents).toContain('❯ ● researcher');
    // Left goes back to the subagents.
    picker.switchTab(-1, entries);
    expect(picker.tab).toBe('subagents');
  });

  it('says so inside the box when the active tab has no agents', () => {
    const tracker = new SubagentTracker();
    tracker.changed('opened', ref);
    const entries = tracker.list();
    const picker = new AgentPicker();
    picker.open(entries, 'main');
    picker.switchTab(1, entries);
    expect(picker.tab).toBe('agents');
    // Nothing to select in an empty tab, so the selection falls back to main.
    expect(picker.selected).toBe(0);
    const rows = subagentRows(entries, 0, style, 100, state(entries, { active: true, selected: picker.selected, offset: picker.offset, tab: picker.tab }));
    expect(rows).toContain(boxed('no agents open'));
    expect(rows.join('\n')).not.toContain('writer');
    // The empty tab still shows its count and no working suffix.
    expect(rows[2]).toContain('[ agents 0 ]');
    // Opening the picker lands on a tab that has agents, whichever was chosen last.
    const reopened = new AgentPicker();
    reopened.tab = 'agents';
    reopened.open(entries, 'main');
    expect(reopened.tab).toBe('subagents');
    expect(reopened.selected).toBe(1);
  });

  it('shows at most four agents of the active tab and scrolls each tab on its own', () => {
    const tracker = new SubagentTracker();
    for (let index = 1; index <= 6; index += 1) tracker.changed('opened', { sessionId: `s${index}` as never, name: `a${index}`, depth: 1, parentId: 'root' as never });
    tracker.changed('opened', { sessionId: 'p1' as never, name: 'b1', depth: 1, parentId: 'root' as never, kind: 'agent' as const });
    const entries = tracker.list();
    const names = (rows: string[]): string[] => rows.flatMap((line) => /(?:\ba\d|\bb\d)\s/.exec(line)?.[0].trim() ?? []);
    const first = subagentRows(entries, 0, style, 100, state(entries));
    expect(names(first)).toEqual(['a1', 'a2', 'a3', 'a4']);
    expect(first).toContain(boxed('↓ 2 more'));
    const picker = new AgentPicker();
    picker.open(entries, 'main');
    for (let step = 0; step < 5; step += 1) picker.move(1, entries);
    expect(picker.selected).toBe(6);
    const scrolled = subagentRows(entries, 0, style, 100, state(entries, { active: true, selected: picker.selected, offset: picker.offset, tab: picker.tab }));
    expect(names(scrolled)).toEqual(['a3', 'a4', 'a5', 'a6']);
    expect(scrolled).toContain(boxed('↑ 2 more'));
    expect(picker.choice(entries).view).toBe('s6');
    // The other tab has its own window: one agent, nothing to scroll.
    picker.switchTab(1, entries);
    expect(picker.offset).toBe(0);
    const agents = subagentRows(entries, 0, style, 100, state(entries, { active: true, selected: picker.selected, offset: picker.offset, tab: picker.tab }));
    expect(names(agents)).toEqual(['b1']);
    expect(agents.join('\n')).not.toContain('more');
    // Back on the subagents, Up from the first agent reaches main.
    picker.switchTab(-1, entries);
    for (let step = 0; step < 7; step += 1) picker.move(-1, entries);
    expect(picker.choice(entries)).toEqual({ view: 'main', entry: null });
  });

  it('badges each kind on the tab it belongs to', () => {
    const labelled = new SubagentTracker();
    labelled.changed('opened', { ...ref, label: 'claude-opus-5-5 +web' });
    labelled.changed('opened', { ...ref, sessionId: 'c3' as never, name: 'researcher', kind: 'agent', label: 'gpt +web' });
    const entries = labelled.list();
    const subagents = subagentRows(entries, 0, style, 100, state(entries)).join('\n');
    expect(subagents).toContain('○ writer  [subagent]  claude-opus-5-5 +web  starting');
    expect(subagents).not.toContain('researcher');
    const agents = subagentRows(entries, 0, style, 100, state(entries, { tab: 'agents' })).join('\n');
    expect(agents).toContain('○ researcher  [agent]  gpt +web  starting');
    expect(agents).toContain('[ subagents 1 · 0 working ]');
  });

  it('draws nothing at all without agents and never overflows the terminal', () => {
    expect(subagentRows([], 0, style, 100)).toEqual([]);
    const entries = tracked().list();
    for (const width of [12, 20, 40, 100, 130]) {
      const rows = subagentRows(entries, 6_000, style, width, state(entries, { active: true, selected: 1 }));
      expect(rows.length).toBeGreaterThan(0);
      for (const line of rows) expect(displayWidth(line)).toBeLessThanOrEqual(width);
    }
  });

  it('drops the agents a closing agent started, even when their own close is missed', () => {
    const tracker = new SubagentTracker();
    tracker.changed('opened', ref);
    tracker.changed('opened', nested);
    tracker.changed('opened', { sessionId: 'child-4' as never, name: 'deep', depth: 3, parentId: nested.sessionId });
    tracker.changed('opened', { sessionId: 'child-5' as never, name: 'other', depth: 1, parentId: 'root' as never });
    expect(tracker.list().map((entry) => entry.ref.name)).toEqual(['writer', 'helper', 'deep', 'other']);
    tracker.changed('closed', ref);
    expect(tracker.list().map((entry) => entry.ref.name)).toEqual(['other']);
    tracker.changed('closed', { ...ref, sessionId: 'child-5' as never });
    expect(subagentRows(tracker.list(), 6_000, style, 100)).toEqual([]);
  });
});

describe('agent navigator tabs', () => {
  const navigator = () => {
    const screen = new Screen(new PassThrough(), false, () => 80);
    const views = new ViewManager(screen, style, async () => []);
    const approvals = new ApprovalQueue(0, () => undefined, () => undefined);
    const userInputs = new UserInputQueue(() => undefined, () => undefined);
    const feed = new SubagentFeed(approvals, userInputs, views, style);
    const failures: string[] = [];
    const nav = new AgentNavigator(views, feed, () => undefined, (message) => failures.push(message));
    return { nav, feed, views, failures };
  };

  it('switches tabs with the arrow actions and shows the chosen agent', async () => {
    const { nav, feed, views } = navigator();
    feed.changed('opened', ref);
    feed.changed('opened', peer);
    expect(nav.tryOpen('')).toBe(true);
    expect(nav.panel()).toMatchObject({ active: true, tab: 'subagents', selected: 1, counts: { subagents: { open: 1, working: 0 }, agents: { open: 1, working: 0 } } });
    nav.act('right');
    expect(nav.panel()).toMatchObject({ tab: 'agents', selected: 1 });
    // Up from the only agent of the tab lands on main, Down returns to it.
    nav.act('up');
    expect(nav.panel().selected).toBe(0);
    nav.act('down');
    expect(nav.panel().selected).toBe(1);
    nav.act('enter');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(views.current).toBe(peer.sessionId);
    expect(nav.active).toBe(false);
    expect(nav.panel().current).toBe(peer.sessionId);
    // Left from the agents tab goes back to the subagents.
    nav.act('left');
    expect(nav.panel().tab).toBe('subagents');
    // Every agent closing closes the picker again.
    feed.changed('closed', ref);
    feed.changed('closed', peer);
    expect(nav.panel().active).toBe(false);
  });
});
