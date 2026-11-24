import {
  emptySubagentProgress,
  foldSubagentProgress,
  type SessionEvent,
  type SessionId,
  type SubagentProgress,
  type SubagentRef,
  type SubagentStatus,
} from '@unagent/contracts';
import { preview } from './render.ts';
import { formatTokens } from './status.ts';
import type { Style } from './style.ts';
import { sanitize, truncate } from './text.ts';

export interface SubagentEntry {
  ref: SubagentRef;
  progress: SubagentProgress;
}

/** Open subagents below the attached session, in the order they opened, with their folded progress. */
export class SubagentTracker {
  private readonly entries = new Map<SessionId, SubagentEntry>();

  /** Replaces everything with what the daemon sent on attach. */
  reset(statuses: readonly SubagentStatus[]): void {
    this.entries.clear();
    for (const status of statuses) {
      this.entries.set(status.subagent.sessionId, { ref: status.subagent, progress: status.progress ?? { ...emptySubagentProgress(), running: status.state === 'running' } });
    }
  }

  changed(change: 'opened' | 'closed', ref: SubagentRef): void {
    if (change === 'closed') this.entries.delete(ref.sessionId);
    else if (!this.entries.has(ref.sessionId)) this.entries.set(ref.sessionId, { ref, progress: emptySubagentProgress() });
  }

  apply(ref: SubagentRef, event: SessionEvent): void {
    const entry = this.entries.get(ref.sessionId) ?? { ref, progress: emptySubagentProgress() };
    this.entries.set(ref.sessionId, { ref, progress: foldSubagentProgress(entry.progress, event) });
  }

  clear(): void {
    this.entries.clear();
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

const stateText = (progress: SubagentProgress, now: number, style: Style): string => {
  const elapsed = progress.startedAt === null ? '' : ` ${formatElapsed((progress.running ? now : (progress.endedAt ?? now)) - progress.startedAt)}`;
  if (progress.pendingApprovals > 0) return style.yellow(`waiting for approval${elapsed}`);
  if (progress.running) return style.cyan(`working${elapsed}`);
  if (progress.outcome === 'failed') return style.red(`failed${elapsed}`);
  if (progress.outcome === 'interrupted') return style.yellow(`interrupted${elapsed}`);
  return progress.outcome === null ? style.dim('starting') : style.green(`idle, answered${elapsed}`);
};

/** What it is doing right now, or what it said last. */
const activityText = (progress: SubagentProgress, style: Style): string => {
  if (progress.activeTool !== null) return `${style.magenta('▸')} ${style.bold(sanitize(progress.activeTool.name))} ${style.dim(preview(progress.activeTool.args, 60))}`;
  if (progress.lastText !== '') return style.dim(`“${preview(progress.lastText, 80)}”`);
  return '';
};

const counts = (progress: SubagentProgress, style: Style): string =>
  style.dim([
    `${progress.steps} step${progress.steps === 1 ? '' : 's'}`,
    `${progress.toolCalls} tool${progress.toolCalls === 1 ? '' : 's'}`,
    progress.tokens > 0 ? `${formatTokens(progress.tokens)} tok` : '',
    progress.tasks > 1 ? `task ${progress.tasks}` : '',
  ].filter((part) => part !== '').join(' · '));

export const SUBAGENT_ROW_LIMIT = 4;

/**
 * Two rows per open subagent, under the status rows: name, state, counts and
 * current activity; then its task. Nested subagents are indented.
 */
export const subagentRows = (entries: readonly SubagentEntry[], now: number, style: Style, width: number): string[] => {
  if (entries.length === 0) return [];
  const working = entries.filter((entry) => entry.progress.running).length;
  const rows = [style.dim(truncate(`subagents ${working} working · ${entries.length - working} idle · the main agent closes them with agent_close`, width))];
  for (const { ref, progress } of entries.slice(0, SUBAGENT_ROW_LIMIT)) {
    const indent = '  '.repeat(ref.depth);
    const dot = progress.running ? style.cyan('●') : style.dim('○');
    const name = `${indent}${dot} ${style.bold(style.magenta(sanitize(ref.name)))}${ref.label === undefined ? '' : ` ${style.cyan(sanitize(ref.label))}`}`;
    const head = [name, stateText(progress, now, style), counts(progress, style), activityText(progress, style)];
    rows.push(truncate(head.filter((part) => part !== '').join('  '), width));
    rows.push(truncate(`${indent}  ${style.dim(`task: ${preview(progress.task === '' ? '…' : progress.task, 200)}`)}`, width));
  }
  if (entries.length > SUBAGENT_ROW_LIMIT) rows.push(style.dim(truncate(`  … ${entries.length - SUBAGENT_ROW_LIMIT} more subagent(s)`, width)));
  return rows;
};
