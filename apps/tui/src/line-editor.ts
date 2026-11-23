import type { Key } from 'node:readline';
import { graphemes, sanitize } from './text.ts';

const isSpace = (grapheme: string): boolean => /^\s+$/u.test(grapheme);

/**
 * Input buffer owned by the TUI (not the terminal driver). The cursor is a
 * UTF-16 index that always sits on a grapheme boundary, so one backspace
 * removes exactly one visible character, including CJK and emoji.
 */
export class LineEditor {
  text = '';
  cursor = 0;
  private readonly history: string[] = [];
  private historyIndex = 0;
  private draft = '';

  insert(value: string): void {
    this.text = this.text.slice(0, this.cursor) + value + this.text.slice(this.cursor);
    this.cursor += value.length;
    this.historyIndex = this.history.length;
  }

  backspace(): void {
    this.removeRange(this.previousBoundary(), this.cursor);
  }

  deleteForward(): void {
    this.removeRange(this.cursor, this.nextBoundary());
  }

  left(): void {
    this.cursor = this.previousBoundary();
  }

  right(): void {
    this.cursor = this.nextBoundary();
  }

  home(): void {
    this.cursor = 0;
  }

  end(): void {
    this.cursor = this.text.length;
  }

  /** Deletes the word before the cursor plus the whitespace in front of the cursor. */
  deleteWordBack(): void {
    const before = graphemes(this.text.slice(0, this.cursor));
    while (before.length > 0 && isSpace(before.at(-1) ?? '')) before.pop();
    while (before.length > 0 && !isSpace(before.at(-1) ?? '')) before.pop();
    this.removeRange(before.join('').length, this.cursor);
  }

  killToStart(): void {
    this.removeRange(0, this.cursor);
  }

  killToEnd(): void {
    this.removeRange(this.cursor, this.text.length);
  }

  clear(): void {
    this.text = '';
    this.cursor = 0;
  }

  historyPrevious(): void {
    if (this.historyIndex === 0) return;
    if (this.historyIndex === this.history.length) this.draft = this.text;
    this.historyIndex -= 1;
    this.load(this.history[this.historyIndex] ?? '');
  }

  historyNext(): void {
    if (this.historyIndex >= this.history.length) return;
    this.historyIndex += 1;
    this.load(this.historyIndex === this.history.length ? this.draft : (this.history[this.historyIndex] ?? ''));
  }

  /** Returns the buffer, records it in history and clears it. */
  take(): string {
    const value = this.text;
    if (value.trim() !== '' && this.history.at(-1) !== value) this.history.push(value);
    this.historyIndex = this.history.length;
    this.draft = '';
    this.clear();
    return value;
  }

  private load(value: string): void {
    this.text = value;
    this.cursor = value.length;
  }

  private removeRange(from: number, to: number): void {
    if (to <= from) return;
    this.text = this.text.slice(0, from) + this.text.slice(to);
    this.cursor = from;
  }

  private boundaries(): number[] {
    const result = [0];
    let index = 0;
    for (const grapheme of graphemes(this.text)) result.push((index += grapheme.length));
    return result;
  }

  private previousBoundary(): number {
    return this.boundaries().filter((boundary) => boundary < this.cursor).at(-1) ?? 0;
  }

  private nextBoundary(): number {
    return this.boundaries().find((boundary) => boundary > this.cursor) ?? this.text.length;
  }
}

type Edit = (editor: LineEditor) => void;

const PLAIN_KEYS: Record<string, Edit> = {
  backspace: (editor) => editor.backspace(),
  delete: (editor) => editor.deleteForward(),
  left: (editor) => editor.left(),
  right: (editor) => editor.right(),
  home: (editor) => editor.home(),
  end: (editor) => editor.end(),
  up: (editor) => editor.historyPrevious(),
  down: (editor) => editor.historyNext(),
};

/** Emacs-style bindings most shells share. */
const CTRL_KEYS: Record<string, Edit> = {
  a: (editor) => editor.home(),
  e: (editor) => editor.end(),
  b: (editor) => editor.left(),
  f: (editor) => editor.right(),
  h: (editor) => editor.backspace(),
  u: (editor) => editor.killToStart(),
  k: (editor) => editor.killToEnd(),
  w: (editor) => editor.deleteWordBack(),
  p: (editor) => editor.historyPrevious(),
  n: (editor) => editor.historyNext(),
};

const bindingFor = (key: Key | undefined): Edit | undefined => {
  const name = key?.name ?? '';
  if (key?.meta === true) return name === 'backspace' ? (editor) => editor.deleteWordBack() : undefined;
  return key?.ctrl === true ? CTRL_KEYS[name] : PLAIN_KEYS[name];
};

/** Applies an editing key; returns false when the key is not an editing key. */
export const applyEditKey = (editor: LineEditor, str: string | undefined, key: Key | undefined): boolean => {
  const edit = bindingFor(key);
  if (edit !== undefined) {
    edit(editor);
    return true;
  }
  if (str === undefined || key?.ctrl === true || key?.meta === true) return false;
  const text = sanitize(str);
  if (text === '') return false;
  editor.insert(text);
  return true;
};
