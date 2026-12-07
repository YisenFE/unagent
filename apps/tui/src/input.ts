import { createInterface, emitKeypressEvents, type Interface, type Key } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import { isShiftReturn, normalizeKeypress } from './keys.ts';
import { LineEditor, applyEditKey } from './line-editor.ts';
import type { PanelKey } from './menu-panel.ts';
import type { PickerAction } from './agent-nav.ts';

export type ApprovalKey = 'y' | 'a' | 'n';

/** What a key does while an approval menu is open. */
export type ApprovalAction =
  | { type: 'answer'; key: ApprovalKey }
  | { type: 'move'; delta: 1 | -1 }
  | { type: 'confirm' }
  | { type: 'unknown' };

/** Keys the slash-command menu takes while it is open. */
export type MenuAction = 'up' | 'down' | 'complete' | 'accept' | 'close';

export interface InputHandlers {
  submit(text: string): void;
  /** True while the slash-command menu lists at least one matching command. */
  menuOpen(): boolean;
  menu(action: MenuAction): void;
  /** Ctrl-C with an empty input, or Esc. */
  interrupt(source: 'ctrl-c' | 'escape'): void;
  eof(): void;
  approvalPending(): boolean;
  approval(action: ApprovalAction): void;
  /** True while an ask_human list/composer is open. Optional so narrow key-test doubles keep working. */
  userInputPending?(): boolean;
  userInputKey?(str: string | undefined, key: Key | undefined): void;
  userInputLine?(text: string): void;
  /** True while a command's interactive list (menu panel) is open; it takes every key. */
  panelOpen(): boolean;
  panel(input: PanelKey | { text: string }): void;
  /** True while the agent picker is open. */
  pickerOpen(): boolean;
  /** Up/Down choose, Left/Right switch tabs, Enter shows the agent, Esc closes. */
  picker(action: PickerAction): void;
  /** Down on an empty input: opens the agent picker when there are agents; false when it did not. */
  openPicker(text: string): boolean;
  changed(): void;
}

export interface InputDriver {
  /** The live input buffer; null when input is read line by line. */
  readonly editor: LineEditor | null;
  close(): void;
}

const PANEL_KEYS: Record<string, PanelKey> = {
  up: 'up', down: 'down', left: 'left', right: 'right', return: 'enter', enter: 'enter', escape: 'escape', backspace: 'backspace', tab: 'tab',
};

const PICKER_KEYS: Record<string, PickerAction> = {
  up: 'up', down: 'down', left: 'left', right: 'right', return: 'enter', enter: 'enter', escape: 'escape',
};

const COMMAND_MENU_KEYS: Record<string, MenuAction> = { up: 'up', down: 'down', tab: 'complete', return: 'accept', escape: 'close' };

const APPROVAL_KEYS: Record<string, ApprovalKey> = { y: 'y', a: 'a', n: 'n', escape: 'n', '1': 'y', '2': 'a', '3': 'n' };

const approvalAnswer = (text: string): ApprovalAction => {
  const key = APPROVAL_KEYS[text.toLowerCase()];
  return key === undefined ? { type: 'unknown' } : { type: 'answer', key };
};

const MENU_KEYS: Record<string, ApprovalAction> = {
  up: { type: 'move', delta: -1 },
  k: { type: 'move', delta: -1 },
  down: { type: 'move', delta: 1 },
  j: { type: 'move', delta: 1 },
  tab: { type: 'move', delta: 1 },
  return: { type: 'confirm' },
  enter: { type: 'confirm' },
};

/** Node reports a lone Esc press as `meta: true`, so it must not be filtered out with other Meta keys. */
const isEscape = (key: Key | undefined): boolean => key?.name === 'escape';

const approvalAction = (str: string | undefined, key: Key | undefined): ApprovalAction => {
  if (key?.ctrl === true || (key?.meta === true && !isEscape(key))) return { type: 'unknown' };
  const name = key?.name ?? '';
  return MENU_KEYS[name] ?? approvalAnswer(name === 'escape' ? 'escape' : (str ?? name));
};

const BRACKETED_PASTE_ON = '\u001b[?2004h';
const BRACKETED_PASTE_OFF = '\u001b[?2004l';
// Kitty keyboard protocol, level 1 (disambiguate): lets terminals tell Shift+Enter
// apart from plain Enter. Unsupported terminals ignore it; CSI-u replies are normalized in keys.ts.
const KEYBOARD_PROTOCOL_ON = '\u001b[>1u';
const KEYBOARD_PROTOCOL_OFF = '\u001b[<u';

type RawCapable = Readable & { setRawMode?: (mode: boolean) => unknown; isTTY?: boolean };

/**
 * Raw-mode keyboard input. Every key is handled here, so the screen and the
 * buffer can never disagree about what the user typed.
 */
export class RawInput implements InputDriver {
  readonly editor = new LineEditor();
  private readonly input: RawCapable;
  private readonly output: Writable;
  private readonly handlers: InputHandlers;
  private pasting = false;
  private readonly onKey = (str: string | undefined, key: Key | undefined): void => this.handle(str, key);

  constructor(input: RawCapable, output: Writable, handlers: InputHandlers) {
    this.input = input;
    this.output = output;
    this.handlers = handlers;
    emitKeypressEvents(input);
    input.setRawMode?.(true);
    input.on('keypress', this.onKey);
    input.resume();
    output.write(BRACKETED_PASTE_ON + KEYBOARD_PROTOCOL_ON);
  }

  close(): void {
    this.input.off('keypress', this.onKey);
    if (this.input.isTTY === true) this.input.setRawMode?.(false);
    this.input.pause();
    this.output.write(KEYBOARD_PROTOCOL_OFF + BRACKETED_PASTE_OFF);
  }

  private handle(rawStr: string | undefined, rawKey: Key | undefined): void {
    const normalized = normalizeKeypress(rawStr, rawKey);
    const str = normalized.str;
    const key: Key = {
      sequence: rawKey?.sequence ?? str ?? '',
      name: normalized.name,
      ctrl: normalized.ctrl,
      meta: normalized.meta,
      shift: normalized.shift,
    };
    const name = key.name ?? '';
    if (name === 'paste-start' || name === 'paste-end') this.togglePaste(name === 'paste-start');
    else if (this.pasting) this.handlePasted(str, key);
    else this.dispatchKey(str, key, name);
  }

  private dispatchKey(str: string | undefined, key: Key, name: string): void {
    if (key.ctrl === true && (name === 'c' || name === 'd')) this.handleControl(name);
    else if (this.handlers.approvalPending()) this.handlers.approval(approvalAction(str, key));
    else if (this.handlers.userInputPending?.() === true) this.handlers.userInputKey?.(str, key);
    else if (this.handlers.panelOpen()) this.handlePanelKey(str, key);
    else this.handleTyping(str, key);
  }

  /** Navigation keys go to the panel; printable text filters it. */
  private handlePanelKey(str: string | undefined, key: Key | undefined): void {
    const named = PANEL_KEYS[key?.name ?? ''];
    if (named !== undefined) this.handlers.panel(named);
    else if (str !== undefined && key?.ctrl !== true && key?.meta !== true && /^[^\p{C}]+$/u.test(str)) this.handlers.panel({ text: str });
  }

  private togglePaste(start: boolean): void {
    this.pasting = start;
    if (!start) this.handlers.changed();
  }

  /** Pasted newlines arrive as Enter; keep them in the buffer instead of submitting. Redraw once at paste end. */
  private handlePasted(str: string | undefined, key: Key | undefined): void {
    if (key?.name === 'return' || key?.name === 'enter') this.editor.insert('\n');
    else applyEditKey(this.editor, str, key);
  }

  /** Shift/Option+Enter, Ctrl+J and the line-feed name insert a newline; plain Return submits. */
  private insertLineBreak(name: string, key: Key | undefined): boolean {
    const enterName = name === 'return' || name === 'enter';
    if (enterName && (isShiftReturn({ name, shift: key?.shift === true }) || key?.meta === true)) {
      this.edit(() => this.editor.insert('\n'));
      return true;
    }
    if (name === 'enter' || (key?.ctrl === true && name === 'j')) {
      this.edit(() => this.editor.insert('\n'));
      return true;
    }
    return false;
  }

  private handleTyping(str: string | undefined, key: Key | undefined): void {
    if (this.handlePickerKey(str, key)) return;
    if (this.handleMenuKey(key)) return;
    const name = key?.name ?? '';
    if (name === 'escape') this.handlers.interrupt('escape');
    else if (this.insertLineBreak(name, key)) return;
    else if (name === 'return') this.handleEnter();
    else if (applyEditKey(this.editor, str, key)) this.handlers.changed();
  }

  /** Arrows (Left/Right switch tabs), Enter and Esc go to the agent picker while it is open; any other key closes it and types. Down on an empty input opens it. */
  private handlePickerKey(str: string | undefined, key: Key | undefined): boolean {
    if (key?.ctrl === true || (key?.meta === true && !isEscape(key))) return false;
    const name = key?.name ?? '';
    if (this.handlers.pickerOpen()) {
      // Shift+Enter is always "newline": dismiss the picker but let handleTyping insert it.
      if (isShiftReturn({ name, shift: key?.shift === true })) {
        this.handlers.picker('escape');
        return false;
      }
      const action = PICKER_KEYS[name];
      if (action !== undefined) {
        this.handlers.picker(action);
        return true;
      }
      this.handlers.picker('escape');
      return false;
    }
    return name === 'down' && this.editor.text === '' && this.handlers.openPicker(this.editor.text);
  }

  /** Arrows, Tab, Enter and Esc go to the slash-command menu while it is open. */
  private handleMenuKey(key: Key | undefined): boolean {
    if (key?.ctrl === true || (key?.meta === true && !isEscape(key))) return false;
    // Shift+Enter must insert a newline instead of running the highlighted command.
    if (key?.shift === true && (key.name === 'return' || key.name === 'enter')) return false;
    const action = COMMAND_MENU_KEYS[key?.name ?? ''];
    if (action === undefined || !this.handlers.menuOpen()) return false;
    this.handlers.menu(action);
    return true;
  }

  /** Ctrl-C clears typed text first, like shells; Ctrl-D on an empty line exits. */
  private handleControl(name: 'c' | 'd'): void {
    if (name === 'c') {
      if (this.editor.text !== '' && !this.handlers.approvalPending()) this.edit(() => this.editor.clear());
      else this.handlers.interrupt('ctrl-c');
      return;
    }
    if (this.editor.text === '') this.handlers.eof();
    else this.edit(() => this.editor.deleteForward());
  }

  /** Enter submits; a trailing backslash turns it into a newline. */
  private handleEnter(): void {
    if (this.editor.text.slice(0, this.editor.cursor).endsWith('\\')) {
      this.edit(() => {
        this.editor.backspace();
        this.editor.insert('\n');
      });
      return;
    }
    const text = this.editor.take().trim();
    this.handlers.changed();
    if (text !== '') this.handlers.submit(text);
  }

  private edit(change: () => void): void {
    change();
    this.handlers.changed();
  }
}

/** Line-by-line input for pipes and tests; no echo, no redraw. */
export class LineInput implements InputDriver {
  readonly editor = null;
  private readonly rl: Interface;

  constructor(input: Readable, handlers: InputHandlers) {
    this.rl = createInterface({ input, terminal: false });
    this.rl.on('line', (line) => {
      const text = line.trim();
      if (handlers.approvalPending()) handlers.approval(approvalAnswer(text));
      else if (handlers.userInputPending?.() === true) handlers.userInputLine?.(text);
      else if (text !== '') handlers.submit(text);
    });
    this.rl.on('close', () => handlers.eof());
  }

  close(): void {
    this.rl.close();
  }
}
