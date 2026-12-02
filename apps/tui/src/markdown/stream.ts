/**
 * Turns incremental model deltas into stable scrollback plus a redrawn open
 * tail.
 *
 * Markdown blocks need multiple lines before they can be rendered (a table,
 * a fenced code block), so deltas are buffered and re-parsed on every chunk:
 * finalized blocks are committed once and never touched, while the single
 * open block at the end is repainted in the screen's live region. A very tall
 * open code block promotes its head rows to scrollback so the live region can
 * never grow past the terminal height.
 */
import type { Style } from '../style.ts';
import { sanitize } from '../text.ts';
import type { Block } from './blocks.ts';
import { parseBlocks } from './blocks.ts';
import { renderBlockRows } from './render.ts';

/** Physical rows the live region may hold before head rows are promoted. */
const MAX_PARTIAL_ROWS = 12;

export interface MarkdownHost {
  /** Current usable width; read on every render so terminal resizes apply. */
  width(): number;
  readonly interactive: boolean;
  /** Rows finalized to scrollback (and to the view history). */
  commit(rows: string[]): void;
  /** Replaces the open tail; a no-op in plain (piped) mode. */
  replacePartial(text: string): void;
}

/** Only code blocks grow row-stable: a growing table would change its column widths. */
const canPromote = (block: Block): boolean => block.kind === 'code';

export class MarkdownStream {
  private buffer = '';
  /** Index of the first block not committed yet. */
  private committed = 0;
  /** Head rows of the open block already promoted to scrollback. */
  private promoted = 0;
  private readonly allRows: string[] = [];
  private readonly host: MarkdownHost;
  private readonly style: Style;

  constructor(host: MarkdownHost, style: Style) {
    this.host = host;
    this.style = style;
  }

  /** Every committed row, for transcript history. */
  get lines(): readonly string[] {
    return this.allRows;
  }

  reset(): void {
    this.buffer = '';
    this.committed = 0;
    this.promoted = 0;
    this.allRows.length = 0;
  }

  append(text: string): void {
    if (text === '') return;
    this.buffer += sanitize(text);
    this.reconcile();
  }

  /**
   * Forces the open tail to commit (end of turn) and resets the buffer so a
   * later delta in the same turn (e.g. after auto-compaction) starts clean.
   * Returns every rendered row accumulated since the last reset/finish.
   */
  finish(): string[] {
    this.reconcile(true);
    this.host.replacePartial('');
    const rows = [...this.allRows];
    this.buffer = '';
    this.committed = 0;
    this.promoted = 0;
    this.allRows.length = 0;
    return rows;
  }

  private reconcile(force = false): void {
    const blocks = parseBlocks(this.buffer);
    const last = blocks.at(-1);
    const finalizable = last === undefined ? 0
      : force || last.kind === 'hr' || last.open === false ? blocks.length
      : blocks.length - 1;

    if (finalizable > this.committed) {
      const rows = renderBlockRows(blocks.slice(this.committed, finalizable), this.style, this.host.width());
      this.land(rows);
      this.committed = finalizable;
      this.promoted = 0;
    }

    const openBlock = blocks[finalizable];
    if (openBlock === undefined) {
      this.host.replacePartial('');
      return;
    }

    const rows = renderBlockRows([openBlock], this.style, this.host.width()).slice(this.promoted);
    if (this.host.interactive && canPromote(openBlock) && rows.length > MAX_PARTIAL_ROWS) {
      const head = rows.slice(0, rows.length - MAX_PARTIAL_ROWS + 1);
      this.land(head);
      this.promoted += head.length;
      this.host.replacePartial(rows.slice(head.length).join('\n'));
    } else {
      this.host.replacePartial(rows.join('\n'));
    }
  }

  private land(rows: string[]): void {
    if (rows.length === 0) return;
    this.host.commit(rows);
    this.allRows.push(...rows);
  }
}
