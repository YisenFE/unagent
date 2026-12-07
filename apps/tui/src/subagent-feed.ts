import type { SessionEvent, AgentRef, AgentStatus } from '@unagent/contracts';
import type { ApprovalQueue } from './approvals.ts';
import type { UserInputQueue } from './user-inputs.ts';
import { preview, renderSubagentChange } from './render.ts';
import type { Style } from './style.ts';
import { SubagentTracker, type SubagentEntry } from './subagents.ts';
import type { ViewManager } from './views.ts';
import { sanitize } from './text.ts';

/**
 * Everything the daemon relays about agents: their whole activity goes to
 * their own view, the main view gets only when they start, answer and
 * close, their approvals join the queue, and their progress feeds the panel.
 */
export class SubagentFeed {
  private readonly tracker = new SubagentTracker();
  private readonly approvals: ApprovalQueue;
  private readonly userInputs: UserInputQueue;
  private readonly views: ViewManager;
  private readonly style: Style;

  constructor(approvals: ApprovalQueue, userInputs: UserInputQueue, views: ViewManager, style: Style) {
    this.approvals = approvals;
    this.userInputs = userInputs;
    this.views = views;
    this.style = style;
  }

  entries(): SubagentEntry[] {
    return this.tracker.list();
  }

  /** Open subagents and their pending approvals, sent on every (re)attach. */
  attached(statuses: readonly AgentStatus[]): void {
    this.tracker.reset(statuses);
    for (const status of statuses) {
      for (const pending of status.pendingApprovals) {
        this.approvals.requested({ ...pending, sessionId: status.subagent.sessionId, subagent: status.subagent }, true);
      }
      for (const pending of status.pendingUserInputs ?? []) {
        this.userInputs.requested({ ...pending, sessionId: status.subagent.sessionId, subagent: status.subagent });
      }
    }
    this.views.print(null);
  }

  changed(change: 'opened' | 'closed', subagent: AgentRef): void {
    this.tracker.changed(change, subagent);
    if (change === 'closed') this.views.closed(subagent);
    this.views.print(renderSubagentChange(change, subagent, this.style));
  }

  event(subagent: AgentRef, event: SessionEvent): void {
    this.tracker.apply(subagent, event);
    if (event.type === 'approval/requested') {
      this.approvals.requested({ requestId: event.requestId, name: event.name, args: event.args, sessionId: subagent.sessionId, subagent });
    } else if (event.type === 'approval/resolved') {
      this.approvals.resolved(event.requestId);
    } else if (event.type === 'user-input/requested') {
      this.userInputs.requested({
        requestId: event.requestId,
        callId: event.callId,
        question: event.question,
        options: event.options,
        allowSupplement: event.allowSupplement,
        ...(event.header === undefined ? {} : { header: event.header }),
        sessionId: subagent.sessionId,
        subagent,
      });
    } else if (event.type === 'user-input/resolved') {
      this.userInputs.resolved(event.requestId);
    }
    this.views.agentEvent(subagent, event);
    this.views.print(this.highlight(subagent, event));
  }

  /** A main-view line when an agent finishes a task: what it concluded, in one line. */
  private highlight(subagent: AgentRef, event: SessionEvent): string | null {
    if (event.type !== 'turn/completed') return null;
    const tag = this.style.magenta(`[${sanitize(subagent.name)}]`);
    if (event.outcome.status !== 'completed') return `  ${tag} ${this.style.yellow(`ended ${event.outcome.status}`)}`;
    const answer = this.tracker.get(subagent.sessionId)?.progress.lastText ?? '';
    return `  ${tag} ${this.style.green('✓ answered')}${answer === '' ? '' : `: ${preview(answer, 160)}`}`;
  }
}
