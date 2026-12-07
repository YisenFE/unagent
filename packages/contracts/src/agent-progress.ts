import type { SessionEvent } from './events.ts';
import type { CallId, JsonValue } from './ids.ts';
import { assistantNarration } from './messages.ts';

/**
 * A short summary of what a subagent is doing, folded from its log. The
 * daemon folds the whole log when a client attaches; the client then folds
 * each relayed event, so both see the same summary.
 */
export interface AgentProgress {
  /** The task it is working on, or worked on last. */
  task: string;
  /** Tasks received so far, the first one included. */
  tasks: number;
  running: boolean;
  /** Log clock times of the current (or last) task. */
  startedAt: number | null;
  endedAt: number | null;
  /** Model steps and tool calls of the current (or last) task. */
  steps: number;
  toolCalls: number;
  /** The tool call it is running or waiting on now. */
  activeTool: { callId: CallId; name: string; args: JsonValue } | null;
  pendingApprovals: number;
  /** Its latest complete text: a note while it works, its answer once done. */
  lastText: string;
  outcome: 'completed' | 'interrupted' | 'failed' | null;
  /** Input plus output tokens over all its model requests. */
  tokens: number;
}

export const emptyAgentProgress = (): AgentProgress => ({
  task: '', tasks: 0, running: false, startedAt: null, endedAt: null, steps: 0, toolCalls: 0,
  activeTool: null, pendingApprovals: 0, lastText: '', outcome: null, tokens: 0,
});

const foldTurn = (progress: AgentProgress, event: SessionEvent): AgentProgress => {
  if (event.type === 'turn/started') {
    return { ...progress, running: true, startedAt: event.at, endedAt: null, steps: 0, toolCalls: 0, activeTool: null, lastText: '', outcome: null };
  }
  if (event.type === 'turn/completed') {
    return { ...progress, running: false, endedAt: event.at, activeTool: null, pendingApprovals: 0, outcome: event.outcome.status };
  }
  if (event.type === 'step/started') return { ...progress, steps: progress.steps + 1 };
  return progress;
};

const foldTool = (progress: AgentProgress, event: SessionEvent): AgentProgress => {
  switch (event.type) {
    case 'tool/requested':
      return { ...progress, toolCalls: progress.toolCalls + 1, activeTool: { callId: event.callId, name: event.name, args: event.args } };
    case 'tool/result':
      return progress.activeTool?.callId === event.callId ? { ...progress, activeTool: null } : progress;
    case 'approval/requested':
      return { ...progress, pendingApprovals: progress.pendingApprovals + 1 };
    case 'approval/resolved':
      return { ...progress, pendingApprovals: Math.max(0, progress.pendingApprovals - 1) };
    default:
      return progress;
  }
};

export const foldAgentProgress = (progress: AgentProgress, event: SessionEvent): AgentProgress => {
  if (event.type === 'input/accepted' && event.source === 'parent') return { ...progress, task: event.text, tasks: progress.tasks + 1 };
  if (event.type === 'model/message' && !event.partial) {
    const narration = assistantNarration(event.message).trim();
    if (narration !== '') return { ...progress, lastText: narration };
  }
  if (event.type === 'model/usage') return { ...progress, tokens: progress.tokens + event.usage.input + event.usage.output };
  return foldTool(foldTurn(progress, event), event);
};

export const projectAgentProgress = (events: readonly SessionEvent[]): AgentProgress =>
  events.reduce(foldAgentProgress, emptyAgentProgress());
