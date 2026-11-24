import { emptyTeamState, foldTeam, type SessionEvent, type SessionSnapshot, type TeamState } from '@unagent/contracts';
import { preview } from './render.ts';
import type { Style } from './style.ts';
import { sanitize, truncate } from './text.ts';

/** Task board and channels of the attached session's team, folded from its `team/*` events. */
export class TeamTracker {
  state: TeamState = emptyTeamState();

  apply(event: SessionEvent): void {
    foldTeam(this.state, event);
  }

  /** A snapshot replaces the replay, so it replaces the folded state too. */
  reset(snapshot: SessionSnapshot): void {
    this.state = emptyTeamState();
    for (const task of snapshot.team?.tasks ?? []) this.state.tasks.set(task.id, task);
    for (const channel of snapshot.team?.channels ?? []) this.state.channels.set(channel.info.name, { info: channel.info, messages: channel.messages });
  }
}

const KIND_MARK = { message: '', decision: ' [decision]', escalate: ' [escalate]' } as const;

/** One transcript line per team event, so the user sees what agents said to each other; null for other events. */
export const renderTeamEvent = (event: SessionEvent, style: Style): string | null => {
  const tag = (channel: string): string => style.blue(`#${sanitize(channel)}`);
  switch (event.type) {
    case 'team/message': {
      const line = `  ${tag(event.channel)} ${style.magenta(sanitize(event.from))}${KIND_MARK[event.kind]}: ${preview(event.text, 200)}`;
      return event.kind === 'escalate' ? style.yellow(line) : line;
    }
    case 'team/channel-opened':
      return `  ${tag(event.channel)} ${style.dim(`opened by ${sanitize(event.by)} with ${event.members.map(sanitize).join(', ')} · ${preview(event.topic, 80)}`)}`;
    case 'team/channel-paused':
      return style.yellow(`  ${tag(event.channel)} paused: ${sanitize(event.reason)}`);
    case 'team/channel-closed':
      return `  ${tag(event.channel)} ${style.green('closed')} by ${sanitize(event.by)}: ${preview(event.resolution, 200)}`;
    case 'team/task': {
      const change = [event.title === undefined ? '' : preview(event.title, 80), event.status ?? '', event.owner === undefined ? '' : `owner ${event.owner ?? 'none'}`]
        .filter((part) => part !== '').join(' · ');
      return `  ${style.cyan(`task ${sanitize(event.taskId)}`)} ${style.dim(`${sanitize(change)} (by ${sanitize(event.by)})`)}`;
    }
    default:
      return null;
  }
};

/** Board and channel summary under the agent panel; empty when the team has neither. */
export const teamRows = (state: TeamState, style: Style, width: number): string[] => {
  const rows: string[] = [];
  const tasks = [...state.tasks.values()];
  if (tasks.length > 0) {
    const count = (status: string): number => tasks.filter((task) => task.status === status).length;
    const blocked = count('blocked');
    rows.push(truncate(`${style.dim('board')} ${count('open')} open · ${count('in_progress')} in progress · ${blocked > 0 ? style.yellow(`${blocked} blocked`) : '0 blocked'} · ${count('done')} done`, width));
  }
  const open = [...state.channels.values()].filter((channel) => channel.info.state !== 'closed');
  for (const { info } of open.slice(0, 3)) {
    const state = info.state === 'paused' ? style.yellow('paused') : style.green('open');
    const escalations = info.escalations > 0 ? style.yellow(` · ${info.escalations} escalation(s)`) : '';
    const decision = info.decisions.at(-1);
    rows.push(truncate(`${style.blue(`#${sanitize(info.name)}`)} ${state} ${style.dim(`${info.members.map(sanitize).join(', ')} · ${info.messages} msgs`)}${escalations}${decision === undefined ? '' : style.dim(` · last decision: ${preview(decision, 60)}`)}`, width));
  }
  if (open.length > 3) rows.push(style.dim(truncate(`  … ${open.length - 3} more channel(s)`, width)));
  return rows;
};

/**
 * What the main view shows of the team: decisions, escalations, channels
 * opening, pausing and closing, and tasks that finish or get blocked. Plain
 * messages and other task edits stay in the agents' own views.
 */
export const renderTeamHighlight = (event: SessionEvent, style: Style): string | null => {
  if (event.type === 'team/message' && event.kind === 'message') return null;
  if (event.type === 'team/task' && event.status !== 'done' && event.status !== 'blocked') return null;
  return renderTeamEvent(event, style);
};
