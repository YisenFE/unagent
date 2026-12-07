import type { Key } from 'node:readline';
import type { RequestId, SessionId, UserInputDecision } from '@unagent/contracts';
import { LineEditor, applyEditKey } from './line-editor.ts';
import { isShiftReturn } from './keys.ts';
import type { PendingUserInput } from './user-inputs.ts';

export type UserInputMode = 'choose' | 'compose';

export interface UserInputAnswerDeps {
  current(): PendingUserInput | null;
  respond(requestId: RequestId, decision: UserInputDecision, sessionId?: SessionId | null): Promise<unknown>;
  refresh(): void;
  notice(message: string): void;
  fail(message: string): void;
}

/** Arrow-selection state machine for one ask_human request. */
export class UserInputAnswerer {
  selected = 0;
  mode: UserInputMode = 'choose';
  readonly editor = new LineEditor();
  private answering = false;
  private readonly deps: UserInputAnswerDeps;

  constructor(deps: UserInputAnswerDeps) {
    this.deps = deps;
  }

  reset(): void {
    this.selected = 0;
    this.mode = 'choose';
    this.editor.clear();
    this.answering = false;
  }

  private get request(): PendingUserInput | null {
    return this.deps.current();
  }

  private get optionCount(): number {
    return this.request?.options.length ?? 0;
  }

  private get supplementIndex(): number | null {
    const request = this.request;
    return request?.allowSupplement === true ? request.options.length : null;
  }

  private get rowCount(): number {
    return this.optionCount + (this.supplementIndex === null ? 0 : 1);
  }

  /** Raw keyboard entry from the TUI driver. */
  key(str: string | undefined, key: Key | undefined): void {
    if (this.request === null || this.answering) return;
    if (this.mode === 'compose') this.composeKey(str, key);
    else this.chooseKey(str, key);
  }

  /** Line mode for pipes/tests: a number chooses, anything else is a supplement. */
  line(raw: string): void {
    const request = this.request;
    if (request === null || this.answering) return;
    const text = raw.trim();
    const index = Number.parseInt(text, 10);
    if (/^\d+$/u.test(text) && Number.isInteger(index)) {
      if (index >= 1 && index <= this.rowCount) {
        this.selected = index - 1;
        this.confirm();
        return;
      }
      this.deps.notice(`Choose 1-${this.rowCount}, or type your supplementary answer`);
      return;
    }
    if (text === '') {
      void this.cancel();
      return;
    }
    this.editor.text = text;
    this.editor.cursor = text.length;
    void this.submitSupplement();
  }

  private chooseKey(str: string | undefined, key: Key | undefined): void {
    const name = key?.name ?? '';
    if (this.moveFromName(name)) return;
    if (name === 'return' || name === 'enter') this.confirm();
    else if (name === 'escape') void this.cancel();
    else if (this.chooseDigit(name)) return;
    else this.startTypedSupplement(str, key);
  }

  private moveFromName(name: string): boolean {
    if (name === 'up' || name === 'k') {
      this.move(-1);
      return true;
    }
    if (name === 'down' || name === 'j' || name === 'tab') {
      this.move(1);
      return true;
    }
    return false;
  }

  private chooseDigit(name: string): boolean {
    if (name < '1' || name > '9') return false;
    const index = Number.parseInt(name, 10) - 1;
    if (index >= this.rowCount) return false;
    this.selected = index;
    this.confirm();
    return true;
  }

  private startTypedSupplement(str: string | undefined, key: Key | undefined): void {
    if (this.supplementIndex === null || str === undefined || key?.ctrl === true || key?.meta === true) return;
    if (!/^[^\p{C}]/u.test(str)) return;
    // Typing any other text jumps straight into the supplementary answer.
    this.startCompose();
    if (this.mode === 'compose' && applyEditKey(this.editor, str, key)) this.deps.refresh();
  }

  private composeKey(str: string | undefined, key: Key | undefined): void {
    const name = key?.name ?? '';
    if (name === 'escape') {
      this.mode = 'choose';
      this.deps.refresh();
      return;
    }
    if (isShiftReturn({ name, shift: key?.shift === true }) || key?.meta === true || (key?.ctrl === true && name === 'j')) {
      this.editor.insert('\n');
      this.deps.refresh();
      return;
    }
    if (name === 'return' || name === 'enter') {
      void this.submitSupplement();
      return;
    }
    if (applyEditKey(this.editor, str, key)) this.deps.refresh();
  }

  private move(delta: 1 | -1): void {
    if (this.rowCount === 0) return;
    this.selected = (this.selected + delta + this.rowCount) % this.rowCount;
    this.deps.refresh();
  }

  private confirm(): void {
    if (this.selected === this.supplementIndex) {
      this.startCompose();
      return;
    }
    const option = this.request?.options[this.selected];
    if (option === undefined) return;
    void this.send({ outcome: 'answered', answer: { text: option.label, selectedIndex: this.selected, custom: false } });
  }

  private startCompose(): void {
    if (this.supplementIndex === null) return;
    this.selected = this.supplementIndex;
    this.mode = 'compose';
    this.deps.refresh();
  }

  private async submitSupplement(): Promise<void> {
    const text = this.editor.text.trim();
    if (text === '') {
      this.deps.notice('Type supplementary details, or Esc to go back');
      this.deps.refresh();
      return;
    }
    await this.send({ outcome: 'answered', answer: { text, selectedIndex: null, custom: true } });
  }

  private async cancel(): Promise<void> {
    await this.send({ outcome: 'cancelled', reason: 'user' });
  }

  private async send(decision: UserInputDecision): Promise<void> {
    const request = this.request;
    if (request === null || this.answering) return;
    this.answering = true;
    try {
      await this.deps.respond(request.requestId, decision, request.sessionId);
    } catch (error) {
      this.answering = false;
      this.deps.fail(error instanceof Error ? error.message : String(error));
    }
  }
}
