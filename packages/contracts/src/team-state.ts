import type { SessionEvent } from './events.ts';
import type { ChannelInfo, ChannelMessage, TeamTask } from './multiagent.ts';

/** Decisions kept in a channel's summary, newest last. */
export const KEPT_DECISIONS = 5;

export interface TeamChannel {
  info: ChannelInfo;
  messages: ChannelMessage[];
}

/** Task board and channels folded from `team/*` events; the kernel and clients fold the same way. */
export interface TeamState {
  tasks: Map<string, TeamTask>;
  channels: Map<string, TeamChannel>;
}

export const emptyTeamState = (): TeamState => ({ tasks: new Map(), channels: new Map() });

const foldTask = (state: TeamState, event: Extract<SessionEvent, { type: 'team/task' }>): void => {
  const current = state.tasks.get(event.taskId) ?? { id: event.taskId, title: '', status: 'open', owner: null, note: '', artifacts: [], updatedBy: event.by };
  state.tasks.set(event.taskId, {
    ...current,
    ...(event.title === undefined ? {} : { title: event.title }),
    ...(event.status === undefined ? {} : { status: event.status }),
    ...(event.owner === undefined ? {} : { owner: event.owner }),
    ...(event.note === undefined ? {} : { note: event.note }),
    ...(event.artifacts === undefined ? {} : { artifacts: event.artifacts }),
    updatedBy: event.by,
  });
};

const foldChannel = (state: TeamState, event: SessionEvent): void => {
  if (event.type !== 'team/message' && event.type !== 'team/channel-paused' && event.type !== 'team/channel-closed') return;
  const channel = state.channels.get(event.channel);
  if (channel === undefined) return;
  const { info } = channel;
  if (event.type === 'team/channel-paused') {
    info.state = 'paused';
    info.pausedReason = event.reason;
  } else if (event.type === 'team/channel-closed') {
    info.state = 'closed';
    info.resolution = event.resolution;
  } else {
    channel.messages.push({ id: event.messageId, from: event.from, kind: event.kind, text: event.text, at: event.at });
    info.messages += 1;
    info.lastAt = event.at;
    if (event.kind === 'decision') info.decisions = [...info.decisions, event.text.slice(0, 200)].slice(-KEPT_DECISIONS);
    if (event.kind === 'escalate') info.escalations += 1;
  }
};

/** Applies one event in place; events that are not `team/*` change nothing. */
export const foldTeam = (state: TeamState, event: SessionEvent): void => {
  if (event.type === 'team/task') foldTask(state, event);
  else if (event.type === 'team/channel-opened') {
    state.channels.set(event.channel, {
      info: {
        name: event.channel, topic: event.topic, goal: event.goal, opener: event.by, members: event.members, state: 'open',
        messages: 0, decisions: [], escalations: 0, pausedReason: null, resolution: null, lastAt: event.at,
      },
      messages: [],
    });
  } else foldChannel(state, event);
};

export const projectTeam = (events: readonly SessionEvent[]): TeamState => {
  const state = emptyTeamState();
  for (const event of events) foldTeam(state, event);
  return state;
};
