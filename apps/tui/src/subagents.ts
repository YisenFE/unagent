import {
  emptyAgentProgress,
  foldAgentProgress,
  type SessionEvent,
  type SessionId,
  type AgentProgress,
  type AgentRef,
  type AgentStatus,
} from '@unagent/contracts';
import { BOX_MAX, boxBottom, boxRow, boxRule, boxTop } from './box.ts';
import { selectedChip, selectedRow } from './highlight.ts';
import { preview } from './render.ts';
import { formatTokens } from './status.ts';
import type { Style } from './style.ts';
import { sanitize } from './text.ts';

export interface SubagentEntry {
  ref: AgentRef;
  progress: AgentProgress;
}

/** Open subagents below the attached session, in the order they opened, with their folded progress. */
export class SubagentTracker {
  private readonly entries = new Map<SessionId, SubagentEntry>();

  /** Replaces everything with what the daemon sent on attach. */
  reset(statuses: readonly AgentStatus[]): void {
    this.entries.clear();
    for (const status of statuses) {
      this.entries.set(status.subagent.sessionId, { ref: status.subagent, progress: status.progress ?? { ...emptyAgentProgress(), running: status.state === 'running' } });
    }
  }

  changed(change: 'opened' | 'closed', ref: AgentRef): void {
    if (change === 'closed') this.drop(ref.sessionId);
    else if (!this.entries.has(ref.sessionId)) this.entries.set(ref.sessionId, { ref, progress: emptyAgentProgress() });
  }

  apply(ref: AgentRef, event: SessionEvent): void {
    const entry = this.entries.get(ref.sessionId) ?? { ref, progress: emptyAgentProgress() };
    this.entries.set(ref.sessionId, { ref, progress: foldAgentProgress(entry.progress, event) });
  }

  clear(): void {
    this.entries.clear();
  }

  get(id: SessionId): SubagentEntry | undefined {
    return this.entries.get(id);
  }

  /** Parents before their children, so nesting can be shown by indentation. */
  list(): SubagentEntry[] {
    const all = [...this.entries.values()];
    const out: SubagentEntry[] = [];
    const visit = (parentId: SessionId | null): void => {
      for (const entry of all) {
        const isRoot = !this.entries.has(entry.ref.parentId);
        if ((parentId === null && isRoot) || entry.ref.parentId === parentId) {
          out.push(entry);
          visit(entry.ref.sessionId);
        }
      }
    };
    visit(null);
    return out;
  }

  /**
   * Removes one agent and everything it started: a missed child close must not
   * leave orphans behind in the panel.
   */
  private drop(id: SessionId): void {
    this.entries.delete(id);
    for (const entry of [...this.entries.values()]) if (entry.ref.parentId === id) this.drop(entry.ref.sessionId);
  }
}

/** 9_500 -> "9s", 75_000 -> "1m15s". */
export const formatElapsed = (ms: number): string => {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m${String(seconds % 60).padStart(2, '0')}s`;
};

const stateText = (progress: AgentProgress, now: number, style: Style): string => {
  const elapsed = progress.startedAt === null ? '' : ` ${formatElapsed((progress.running ? now : (progress.endedAt ?? now)) - progress.startedAt)}`;
  if (progress.pendingApprovals > 0) return style.yellow(`waiting for approval${elapsed}`);
  if (progress.running) return style.cyan(`working${elapsed}`);
  if (progress.outcome === 'failed') return style.red(`failed${elapsed}`);
  if (progress.outcome === 'interrupted') return style.yellow(`interrupted${elapsed}`);
  return progress.outcome === null ? style.dim('starting') : style.green(`idle, answered${elapsed}`);
};

/** What it is doing right now, or what it said last. */
const activityText = (progress: AgentProgress, style: Style): string => {
  if (progress.activeTool !== null) return `${style.magenta('▸')} ${style.bold(sanitize(progress.activeTool.name))} ${style.dim(preview(progress.activeTool.args, 60))}`;
  if (progress.lastText !== '') return style.dim(`“${preview(progress.lastText, 80)}”`);
  return '';
};

const counts = (progress: AgentProgress, style: Style): string =>
  style.dim([
    `${progress.steps} step${progress.steps === 1 ? '' : 's'}`,
    `${progress.toolCalls} tool${progress.toolCalls === 1 ? '' : 's'}`,
    progress.tokens > 0 ? `${formatTokens(progress.tokens)} tok` : '',
    progress.tasks > 1 ? `task ${progress.tasks}` : '',
  ].filter((part) => part !== '').join(' · '));

/** The panel's two tabs: agents this session started, and agents another agent started. */
export type AgentTab = 'subagents' | 'agents';

export const AGENT_TABS: readonly AgentTab[] = ['subagents', 'agents'];

/** Which tab an entry belongs to; a missing kind means subagent, as older daemons send. */
export const agentTabOf = (entry: SubagentEntry): AgentTab => (entry.ref.kind === 'agent' ? 'agents' : 'subagents');

/** One tab's agents, in panel order (parents before their children). */
export const tabEntries = (entries: readonly SubagentEntry[], tab: AgentTab): SubagentEntry[] =>
  entries.filter((entry) => agentTabOf(entry) === tab);

/** How many agents are open per tab and how many of those are working right now. */
export interface AgentTabCounts {
  open: number;
  working: number;
}

/** Per-tab totals for the header and the tab line. */
export const agentCounts = (entries: readonly SubagentEntry[]): Record<AgentTab, AgentTabCounts> => {
  const totals: Record<AgentTab, AgentTabCounts> = { subagents: { open: 0, working: 0 }, agents: { open: 0, working: 0 } };
  for (const entry of entries) {
    const total = totals[agentTabOf(entry)];
    total.open += 1;
    if (entry.progress.running) total.working += 1;
  }
  return totals;
};

/** Where the agent panel's selection and window are, and which view is shown. */
export interface PanelState {
  /** Picker open: arrows move the selection. */
  active: boolean;
  /** 0 is main; 1..n are the agents of the active tab, in panel order. */
  selected: number;
  /** First agent row of the active tab in view. */
  offset: number;
  /** Session id of the agent shown, or 'main'. */
  current: string;
  /** Which tab the rows and the selection follow. */
  tab: AgentTab;
  /** Open and working agents per tab; the panel prints these numbers. */
  counts: Record<AgentTab, AgentTabCounts>;
}

export const AGENT_WINDOW = 4;

const kindBadge = (entry: SubagentEntry, style: Style): string =>
  entry.ref.kind === 'agent' ? style.yellow('[agent]') : style.dim('[subagent]');

const agentRow = (entry: SubagentEntry, now: number, style: Style, marks: { selected: boolean; viewing: boolean }): string => {
  const { ref, progress } = entry;
  // Depth 1 is a direct child of main; deeper agents (e.g. a subagent of an agent) are indented under their launcher.
  const indent = '  '.repeat(Math.max(0, ref.depth - 1));
  const pointer = marks.selected ? style.cyan('❯') : ' ';
  const dot = progress.running ? style.cyan('●') : style.dim('○');
  const name = marks.selected ? style.cyan(style.bold(sanitize(ref.name))) : style.bold(style.magenta(sanitize(ref.name)));
  const label = ref.label === undefined ? '' : style.cyan(sanitize(ref.label));
  const viewing = marks.viewing ? style.green('(viewing)') : '';
  return [`${pointer} ${indent}${dot} ${name}`, kindBadge(entry, style), label, viewing, stateText(progress, now, style), counts(progress, style), activityText(progress, style)]
    .filter((part) => part !== '').join('  ');
};

/** Title row of the box: the panel name and how many agents work or idle right now. */
const headerLine = (totals: Record<AgentTab, AgentTabCounts>, style: Style): string => {
  const open = totals.subagents.open + totals.agents.open;
  const working = totals.subagents.working + totals.agents.working;
  return `${style.bold('agents')}${style.dim(` · ${working} working · ${open - working} idle`)}`;
};

/** "[ subagents 2 · 1 working ]"; an empty tab only names itself and its (zero) count. */
const tabLabel = (tab: AgentTab, total: AgentTabCounts): string =>
  total.open === 0 ? `[ ${tab} 0 ]` : `[ ${tab} ${total.open} · ${total.working} working ]`;

/** One chip per tab, active one on the shared selection background, the rest gray. */
const tabLine = (active: AgentTab, totals: Record<AgentTab, AgentTabCounts>, style: Style): string =>
  AGENT_TABS.map((tab) => {
    const label = tabLabel(tab, totals[tab]);
    return tab === active ? selectedChip(label, style) : style.gray(label);
  }).join('  ');

/**
 * The agent panel under the status rows: a box like the /model menu, with a
 * title, the two tabs (subagents, agents), a rule, then at most four agents of
 * the active tab (the window scrolls with the selection) and a rule before the
 * hints. Agents started by another agent are indented under it. While the
 * picker is open, a "main" row comes first and the selected task shows.
 */
export const subagentRows = (entries: readonly SubagentEntry[], now: number, style: Style, width: number, panel?: PanelState): string[] => {
  if (entries.length === 0) return [];
  const state: PanelState = panel ?? { active: false, selected: 0, offset: 0, current: 'main', tab: 'subagents', counts: agentCounts(entries) };
  // Wide terminals keep the box readable; the box never grows past the terminal either.
  const boxWidth = Math.min(width, BOX_MAX);
  const inner = Math.max(1, boxWidth - 4);
  const list = tabEntries(entries, state.tab);
  const offset = Math.min(state.offset, Math.max(0, list.length - AGENT_WINDOW));
  const row = (content: string): string => boxRow(content, boxWidth, style);
  const rows = [boxTop(boxWidth, style), row(headerLine(state.counts, style)), row(tabLine(state.tab, state.counts, style)), boxRule(boxWidth, style)];
  if (state.active || state.current !== 'main') {
    const selected = state.active && state.selected === 0;
    const text = `${selected ? '❯' : ' '} main${state.current === 'main' ? ' (viewing)' : ''}`;
    rows.push(row(selected ? selectedRow(text, inner, style) : style.dim(text)));
  }
  if (offset > 0) rows.push(row(style.dim(`↑ ${offset} more`)));
  if (list.length === 0) rows.push(row(style.dim(`no ${state.tab} open`)));
  list.slice(offset, offset + AGENT_WINDOW).forEach((entry, index) => {
    const selected = state.active && state.selected === offset + index + 1;
    const text = agentRow(entry, now, style, { selected, viewing: state.current === entry.ref.sessionId });
    rows.push(row(selected ? selectedRow(text, inner, style) : text));
    if (selected) rows.push(row(`      ${style.dim(`task: ${preview(entry.progress.task === '' ? '…' : entry.progress.task, 200)}`)}`));
  });
  const below = list.length - offset - AGENT_WINDOW;
  if (below > 0) rows.push(row(style.dim(`↓ ${below} more`)));
  rows.push(boxRule(boxWidth, style));
  rows.push(row(style.gray(state.active ? '↑/↓ choose · ←/→ tab · Enter show · Esc close' : '↓ on an empty line to pick an agent')));
  rows.push(boxBottom(boxWidth, style));
  return rows;
};
