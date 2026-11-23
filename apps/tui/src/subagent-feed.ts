import type { SessionEvent, SubagentRef, SubagentStatus } from '@unagent/contracts';
import type { ApprovalQueue } from './approvals.ts';
import { renderSubagentChange, renderSubagentEvent } from './render.ts';
import type { Style } from './style.ts';
import { SubagentTracker, type SubagentEntry } from './subagents.ts';

export interface FeedOutput {
  print(line: string): void;
  refresh(): void;
}

/**
 * Everything the daemon relays about subagents: their activity goes to the
 * transcript under their name, their approvals join the queue, and their
 * progress feeds the panel under the input box.
 */
export class SubagentFeed {
  private readonly tracker = new SubagentTracker();
  private readonly approvals: ApprovalQueue;
  private readonly out: FeedOutput;
  private readonly style: Style;

  constructor(approvals: ApprovalQueue, out: FeedOutput, style: Style) {
    this.approvals = approvals;
    this.out = out;
    this.style = style;
  }

  entries(): SubagentEntry[] {
    return this.tracker.list();
  }

  /** Open subagents and their pending approvals, sent on every (re)attach. */
  attached(statuses: readonly SubagentStatus[]): void {
    this.tracker.reset(statuses);
    for (const status of statuses) {
      for (const pending of status.pendingApprovals) {
        this.approvals.requested({ ...pending, sessionId: status.subagent.sessionId, subagent: status.subagent }, true);
      }
    }
    this.out.refresh();
  }

  changed(change: 'opened' | 'closed', subagent: SubagentRef): void {
    this.tracker.changed(change, subagent);
    this.out.print(renderSubagentChange(change, subagent, this.style));
  }

  event(subagent: SubagentRef, event: SessionEvent): void {
    this.tracker.apply(subagent, event);
    if (event.type === 'approval/requested') {
      this.approvals.requested({ requestId: event.requestId, name: event.name, args: event.args, sessionId: subagent.sessionId, subagent });
    } else if (event.type === 'approval/resolved') {
      this.approvals.resolved(event.requestId);
    }
    const line = renderSubagentEvent(subagent, event, this.style);
    if (line !== null) this.out.print(line);
    else this.out.refresh();
  }
}
