import type { JsonValue, RequestId, SessionId, SubagentRef } from '@unagent/contracts';

/** One approval waiting for the user: of the attached session, or of a subagent below it. */
export interface PendingApproval {
  requestId: RequestId;
  name: string;
  args: JsonValue;
  /** Session to answer to; null for the attached session. */
  sessionId: SessionId | null;
  /** Set when a subagent asked; shown so the user knows who wants the permission. */
  subagent: SubagentRef | null;
}

/**
 * Approvals shown one at a time, oldest first. A request is queued only if it
 * is still open after `delayMs`: policy answers (read-only, allow-all, lists)
 * resolve within a few milliseconds and should never flash a prompt.
 */
export class ApprovalQueue {
  selected = 0;
  private readonly items: PendingApproval[] = [];
  private readonly timers = new Map<RequestId, NodeJS.Timeout>();
  private readonly delayMs: number;
  private readonly onCurrent: (item: PendingApproval) => void;
  private readonly onEmpty: () => void;

  constructor(delayMs: number, onCurrent: (item: PendingApproval) => void, onEmpty: () => void) {
    this.delayMs = delayMs;
    this.onCurrent = onCurrent;
    this.onEmpty = onEmpty;
  }

  get current(): PendingApproval | null {
    return this.items[0] ?? null;
  }

  /** `immediate` skips the delay, for requests that were already open when the client attached. */
  requested(item: PendingApproval, immediate = false): void {
    if (this.timers.has(item.requestId) || this.items.some((entry) => entry.requestId === item.requestId)) return;
    if (immediate) {
      this.add(item);
      return;
    }
    const timer = setTimeout(() => {
      this.timers.delete(item.requestId);
      this.add(item);
    }, this.delayMs);
    timer.unref();
    this.timers.set(item.requestId, timer);
  }

  resolved(requestId: RequestId): void {
    clearTimeout(this.timers.get(requestId));
    this.timers.delete(requestId);
    const index = this.items.findIndex((entry) => entry.requestId === requestId);
    if (index < 0) return;
    this.items.splice(index, 1);
    if (index > 0) return;
    this.selected = 0;
    const next = this.items[0];
    if (next === undefined) this.onEmpty();
    else this.onCurrent(next);
  }

  /** How many more approvals wait behind the one shown. */
  get waiting(): number {
    return Math.max(0, this.items.length - 1);
  }

  clear(): void {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }

  private add(item: PendingApproval): void {
    this.items.push(item);
    if (this.items.length === 1) {
      this.selected = 0;
      this.onCurrent(item);
    } else {
      this.onEmpty();
    }
  }
}
