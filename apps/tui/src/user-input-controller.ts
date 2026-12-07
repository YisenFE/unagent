import type { Key } from 'node:readline';
import type { AgentRef, RequestId, SessionId, SessionEvent, UserInputDecision } from '@unagent/contracts';
import { UserInputAnswerer } from './user-input-answer.ts';
import { UserInputQueue, type PendingUserInput } from './user-inputs.ts';

export interface UserInputControllerDeps {
  respond(requestId: RequestId, decision: UserInputDecision, sessionId: SessionId | null): Promise<unknown>;
  refresh(): void;
  notice(message: string): void;
  fail(message: string): void;
  onCurrent(request: PendingUserInput): void;
}

/** Owns the visible ask_human queue and its keyboard state machine. */
export class UserInputController {
  current: PendingUserInput | null = null;
  readonly queue: UserInputQueue;
  readonly answerer: UserInputAnswerer;

  constructor(deps: UserInputControllerDeps) {
    this.queue = new UserInputQueue(
      (item) => {
        this.current = item;
        this.answerer.reset();
        deps.onCurrent(item);
      },
      () => {
        this.current = this.queue.current;
        deps.refresh();
      },
    );
    this.answerer = new UserInputAnswerer({
      current: () => this.current,
      respond: deps.respond,
      refresh: deps.refresh,
      notice: deps.notice,
      fail: deps.fail,
    });
  }

  pending(): boolean {
    return this.current !== null;
  }

  key(str: string | undefined, key: Key | undefined): void {
    this.answerer.key(str, key);
  }

  line(text: string): void {
    this.answerer.line(text);
  }

  clear(): void {
    this.queue.clear();
    this.current = null;
  }

  viewState() {
    if (this.current === null) return null;
    return {
      request: this.current,
      selected: this.answerer.selected,
      mode: this.answerer.mode,
      text: this.answerer.editor.text,
      cursor: this.answerer.editor.cursor,
      waiting: this.queue.waiting,
    };
  }

  requestedFromEvent(event: Extract<SessionEvent, { type: 'user-input/requested' }>, subagent: AgentRef | null): void {
    this.queue.requested({
      requestId: event.requestId,
      callId: event.callId,
      question: event.question,
      options: event.options,
      allowSupplement: event.allowSupplement,
      ...(event.header === undefined ? {} : { header: event.header }),
      sessionId: subagent?.sessionId ?? null,
      subagent,
    });
  }

  /** Handles main-session events. Returns true when the caller should stop event rendering. */
  handleMainEvent(event: SessionEvent): boolean {
    if (event.type === 'user-input/requested') {
      this.requestedFromEvent(event, null);
      return true;
    }
    if (event.type === 'user-input/resolved') this.queue.resolved(event.requestId);
    return false;
  }
}
