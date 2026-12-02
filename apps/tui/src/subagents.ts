import {
  emptyAgentProgress,
  foldAgentProgress,
  type SessionEvent,
  type SessionId,
  type AgentProgress,
  type AgentRef,
  type AgentStatus,
} from '@unagent/contracts';
import { selectedRow } from './highlight.ts';
import { preview } from './render.ts';
import { formatTokens } from './status.ts';
import type { Style } from './style.ts';
import { sanitize, truncate } from './text.ts';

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
    if (change === 'closed') this.entries.delete(ref.sessionId);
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

/** Where the agent panel's selection and window are, and which view is shown. */
export interface PanelState {
  /** Picker open: arrows move the selection. */
  active: boolean;
  /** 0 is main; 1..n are agents in panel order. */
  selected: number;
  /** First agent row in view. */
  offset: number;
  /** Session id of the agent shown, or 'main'. */
  current: string;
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

/**
 * The agent panel under the status rows: a header, then at most four agents
 * (the window scrolls with the selection). Collaborating agents and subagents
 * are badged; agents started by another agent are indented under it. While
 * the picker is open, a "main" row comes first and the selected task shows.
 */
export const subagentRows = (entries: readonly SubagentEntry[], now: number, style: Style, width: number, panel?: PanelState): string[] => {
  if (entries.length === 0) return [];
  const state: PanelState = panel ?? { active: false, selected: 0, offset: 0, current: 'main' };
  const working = entries.filter((entry) => entry.progress.running).length;
  const hint = state.active ? '↑/↓ choose · Enter show · Esc close' : '↓ on an empty line to pick one';
  const rows = [style.dim(truncate(`agents ${working} working · ${entries.length - working} idle · ${hint}`, width))];
  if (state.active || state.current !== 'main') {
    const selected = state.active && state.selected === 0;
    const text = `${selected ? '❯' : ' '} main${state.current === 'main' ? ' (viewing)' : ''}`;
    rows.push(selected ? selectedRow(text, width, style) : style.dim(truncate(text, width)));
  }
  const offset = Math.min(state.offset, Math.max(0, entries.length - AGENT_WINDOW));
  if (offset > 0) rows.push(style.dim(truncate(`  ↑ ${offset} more`, width)));
  entries.slice(offset, offset + AGENT_WINDOW).forEach((entry, index) => {
    const selected = state.active && state.selected === offset + index + 1;
    const row = agentRow(entry, now, style, { selected, viewing: state.current === entry.ref.sessionId });
    rows.push(selected ? selectedRow(row, width, style) : truncate(row, width));
    if (selected) rows.push(truncate(`      ${style.dim(`task: ${preview(entry.progress.task === '' ? '…' : entry.progress.task, 200)}`)}`, width));
  });
  const below = entries.length - offset - AGENT_WINDOW;
  if (below > 0) rows.push(style.dim(truncate(`  ↓ ${below} more`, width)));
  return rows;
};
