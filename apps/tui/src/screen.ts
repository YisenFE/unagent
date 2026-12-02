import type { Writable } from 'node:stream';
import { NO_WRAP, wrap, type Layout } from './layout.ts';

const CSI = '\u001b[';
const HIDE_CURSOR = `${CSI}?25l`;
const SHOW_CURSOR = `${CSI}?25h`;

const EMPTY_VIEW: Layout = { rows: [], cursorRow: 0, cursorCol: 0 };

type HeldOutput = { kind: 'print'; text: string } | { kind: 'stream'; text: string } | { kind: 'end' };

/**
 * Scrollback plus a redrawable live region at the bottom (streaming partial
 * line, status, input box). Before anything is committed to scrollback, the
 * live region is erased; afterwards it is drawn again. Each frame is written
 * in one call so the terminal never shows a half-drawn state.
 *
 * When `interactive` is false (pipes, tests) nothing is redrawn: lines and
 * stream text are written as plain text.
 */
export class Screen {
  readonly interactive: boolean;
  private readonly out: Writable;
  private readonly columns: () => number;
  private live: () => Layout = () => EMPTY_VIEW;
  private partial = '';
  private atLineStart = true;
  private drawnCursorRow = 0;
  private closed = false;
  /** During startup, output calls are captured here instead of written, so the header can precede a resume replay. */
  private held: HeldOutput[] | null = null;

  /** Buffers every print/stream call until `release`; refreshes are skipped. */
  hold(): void {
    this.held = [];
  }

  /** Prints the prelude (the header) first, then replays everything buffered during attach. */
  release(prelude: readonly string[] = []): void {
    const queued = this.held ?? [];
    this.held = null;
    if (prelude.length > 0) this.print(prelude.join('\n'));
    for (const item of queued) {
      if (item.kind === 'print') this.print(item.text);
      else if (item.kind === 'stream') this.stream(item.text);
      else this.endStream();
    }
  }

  constructor(out: Writable, interactive: boolean, columns: () => number) {
    this.out = out;
    this.interactive = interactive;
    this.columns = columns;
  }

  /** Usable width. One column is kept free so a full row never leaves the cursor in the terminal's pending-wrap state. */
  get width(): number {
    return Math.max(20, this.columns() - 1);
  }

  setLive(view: () => Layout): void {
    this.live = view;
  }

  /** Commits text (which may span lines) to scrollback, followed by a newline. */
  print(text: string): void {
    if (this.closed) return;
    if (this.held !== null) {
      this.held.push({ kind: 'print', text });
      return;
    }
    if (!this.interactive) {
      // No width to cut to; the no-wrap markers are just removed.
      this.out.write(`${this.atLineStart ? '' : '\n'}${text.split(NO_WRAP).join('')}\n`);
      this.atLineStart = true;
      return;
    }
    // Unfinished streamed text came first, so it is committed first.
    const pending = this.partial;
    this.partial = '';
    this.frame([...(pending === '' ? [] : wrap(pending, this.width)), ...wrap(text, this.width)]);
  }

  /** Appends streamed text. Complete lines go to scrollback; the unfinished line stays in the live region. */
  stream(text: string): void {
    if (this.closed || text === '') return;
    if (this.held !== null) {
      this.held.push({ kind: 'stream', text });
      return;
    }
    if (!this.interactive) {
      this.out.write(text);
      this.atLineStart = text.endsWith('\n');
      return;
    }
    const lines = `${this.partial}${text}`.split('\n');
    this.partial = lines.pop() ?? '';
    this.frame(lines.flatMap((line) => wrap(line, this.width)));
  }

  /** Ends the streamed message: its last line is committed even without a trailing newline. */
  endStream(): void {
    if (this.closed) return;
    if (this.held !== null) {
      this.held.push({ kind: 'end' });
      return;
    }
    if (!this.interactive) {
      if (!this.atLineStart) this.out.write('\n');
      this.atLineStart = true;
      return;
    }
    if (this.partial === '') return;
    const line = this.partial;
    this.partial = '';
    this.frame(wrap(line, this.width));
  }

  /** Clears the terminal and its scrollback, commits `lines`, then redraws the live region; used to switch what is on screen. */
  replace(lines: readonly string[]): void {
    if (this.closed) return;
    if (!this.interactive) {
      for (const line of lines) this.print(line);
      return;
    }
    this.partial = '';
    this.drawnCursorRow = 0;
    let output = `${HIDE_CURSOR}${CSI}2J${CSI}3J${CSI}H`;
    for (const row of lines.flatMap((line) => wrap(line, this.width))) output += `${row}\r\n`;
    output += this.drawLive() + SHOW_CURSOR;
    this.out.write(output);
  }

  refresh(): void {
    if (this.interactive && !this.closed && this.held === null) this.frame([]);
  }

  /** Erases the live region and leaves the cursor at the start of a clean line. */
  close(): void {
    if (this.closed) return;
    this.endStream();
    if (this.interactive) this.out.write(`${this.eraseLive()}${SHOW_CURSOR}`);
    this.closed = true;
  }

  /**
   * The only thing left after an intentional exit: clear the visible viewport
   * (scrollback is kept) and print one gray resume line. In pipes/tests the
   * line is just appended without cursor/clear sequences.
   */
  farewell(line: string): void {
    if (line === '') return;
    if (!this.interactive) {
      this.out.write(`${line}\n`);
      return;
    }
    this.out.write(`${CSI}H${CSI}2J${line}\n`);
  }

  private frame(committed: string[]): void {
    let output = HIDE_CURSOR + this.eraseLive();
    for (const row of committed) output += `${row}\r\n`;
    output += this.drawLive() + SHOW_CURSOR;
    this.out.write(output);
  }

  private eraseLive(): string {
    const up = this.drawnCursorRow > 0 ? `${CSI}${this.drawnCursorRow}A` : '';
    this.drawnCursorRow = 0;
    return `${up}\r${CSI}J`;
  }

  private drawLive(): string {
    const partialRows = this.partial === '' ? [] : wrap(this.partial, this.width);
    const view = this.live();
    const rows = [...partialRows, ...view.rows];
    if (rows.length === 0) return '';
    const cursorRow = partialRows.length + view.cursorRow;
    const up = rows.length - 1 - cursorRow;
    this.drawnCursorRow = cursorRow;
    return `${rows.join('\r\n')}${up > 0 ? `${CSI}${up}A` : ''}${CSI}${view.cursorCol + 1}G`;
  }
}
