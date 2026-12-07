import type { AgentRef, PendingUserInput as PendingUserInputData, RequestId, SessionId } from '@unagent/contracts';

/** One ask_human request waiting for the attached session or a subagent below it. */
export interface PendingUserInput extends PendingUserInputData {
  /** Session to answer to; null means the attached session. */
  sessionId: SessionId | null;
  subagent: AgentRef | null;
}

/** User questions shown one at a time, oldest first. */
export class UserInputQueue {
  private readonly items: PendingUserInput[] = [];
  private readonly onCurrent: (item: PendingUserInput) => void;
  private readonly onEmpty: () => void;

  constructor(onCurrent: (item: PendingUserInput) => void, onEmpty: () => void) {
    this.onCurrent = onCurrent;
    this.onEmpty = onEmpty;
  }

  get current(): PendingUserInput | null {
    return this.items[0] ?? null;
  }

  requested(item: PendingUserInput): void {
    if (this.items.some((entry) => entry.requestId === item.requestId)) return;
    this.items.push(item);
    if (this.items.length === 1) this.onCurrent(item);
  }

  resolved(requestId: RequestId): void {
    const index = this.items.findIndex((entry) => entry.requestId === requestId);
    if (index < 0) return;
    this.items.splice(index, 1);
    if (index > 0) return;
    const next = this.items[0];
    if (next === undefined) this.onEmpty();
    else this.onCurrent(next);
  }

  get waiting(): number {
    return Math.max(0, this.items.length - 1);
  }

  clear(): void {
    this.items.length = 0;
  }
}
