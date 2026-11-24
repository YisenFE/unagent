import type { ApprovalScope, RequestId, SessionId } from '@unagent/contracts';
import type { PendingApproval } from './approvals.ts';
import type { ApprovalAction, ApprovalKey } from './input.ts';
import { APPROVAL_OPTIONS } from './view.ts';

const ANSWERS = { y: ['allow', 'once'], a: ['allow', 'session'], n: ['deny', 'once'] } as const;

export interface ApprovalAnswerDeps {
  current(): PendingApproval | null;
  respond(requestId: RequestId, decision: 'allow' | 'deny', scope: ApprovalScope, sessionId?: SessionId): Promise<unknown>;
  refresh(): void;
  /** Interactive: a short notice; plain: print the prompt again. */
  unknownKey(approval: PendingApproval): void;
  fail(message: string): void;
}

/** Menu selection and answering of the approval shown now; one answer is sent at a time. */
export class ApprovalAnswerer {
  selected = 0;
  private answering = false;
  private readonly deps: ApprovalAnswerDeps;

  constructor(deps: ApprovalAnswerDeps) {
    this.deps = deps;
  }

  act(action: ApprovalAction): void {
    const approval = this.deps.current();
    if (approval === null) return;
    if (action.type === 'move') {
      const count = APPROVAL_OPTIONS.length;
      this.selected = (this.selected + action.delta + count) % count;
      this.deps.refresh();
    } else if (action.type === 'confirm') {
      void this.answer(APPROVAL_OPTIONS[this.selected]?.key ?? 'n');
    } else if (action.type === 'answer') {
      void this.answer(action.key);
    } else {
      this.deps.unknownKey(approval);
    }
  }

  private async answer(key: ApprovalKey): Promise<void> {
    const approval = this.deps.current();
    if (approval === null || this.answering) return;
    const [decision, scope] = ANSWERS[key];
    this.answering = true;
    try {
      await this.deps.respond(approval.requestId, decision, scope, approval.sessionId ?? undefined);
    } catch (error) {
      this.deps.fail(error instanceof Error ? error.message : String(error));
    } finally {
      this.answering = false;
    }
  }
}
