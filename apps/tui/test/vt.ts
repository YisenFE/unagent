import { graphemeWidth, graphemes } from '../src/text.ts';

const ESC = '\u001b';
const CSI_SEQUENCE = new RegExp(`^${ESC}\\[([?<>=!0-9;:]*)([@-~])`);

/**
 * Minimal terminal emulator for tests: enough of VT100 to replay what the TUI
 * writes (printable text with wide characters, CR, LF, CUU, CHA, ED, SGR and
 * private modes) and read back what a user would see. Wraps at `columns`.
 */
export class VirtualTerminal {
  readonly columns: number;
  readonly lines: string[][] = [[]];
  row = 0;
  col = 0;
  private pending = '';

  constructor(columns: number) {
    this.columns = columns;
  }

  write(data: string): void {
    let text = this.pending + data;
    this.pending = '';
    while (text !== '') {
      const escape = CSI_SEQUENCE.exec(text);
      if (escape !== null) {
        this.csi(escape[1] ?? '', escape[2] ?? '');
        text = text.slice(escape[0].length);
        continue;
      }
      if (text.startsWith(ESC)) {
        // Incomplete sequence at a chunk boundary.
        this.pending = text;
        return;
      }
      const [grapheme] = graphemes(text);
      if (grapheme === undefined) return;
      this.put(grapheme);
      text = text.slice(grapheme.length);
    }
  }

  /** Visible text of each row, trailing spaces removed. */
  screen(): string[] {
    return this.lines.map((cells) => cells.join('').replace(/\s+$/, ''));
  }

  private put(grapheme: string): void {
    if (grapheme === '\r') {
      this.col = 0;
      return;
    }
    if (grapheme === '\n' || grapheme === '\r\n') {
      if (grapheme === '\r\n') this.col = 0;
      this.down();
      return;
    }
    const width = graphemeWidth(grapheme);
    if (this.col + width > this.columns) {
      this.col = 0;
      this.down();
    }
    const cells = this.line();
    while (cells.length < this.col) cells.push(' ');
    cells[this.col] = grapheme;
    // A wide character occupies its second cell with an empty placeholder.
    if (width === 2) cells[this.col + 1] = '';
    this.col += width;
  }

  private csi(params: string, final: string): void {
    const n = Number.parseInt(params, 10);
    const count = Number.isNaN(n) ? 1 : n;
    if (final === 'A') this.row = Math.max(0, this.row - count);
    else if (final === 'H') {
      this.row = 0;
      this.col = 0;
    } else if (final === 'J' && (params === '2' || params === '3')) {
      if (params === '2') this.lines.splice(0, this.lines.length, []);
    }
    else if (final === 'G') this.col = count - 1;
    else if (final === 'J') {
      this.line().length = Math.min(this.line().length, this.col);
      this.lines.length = this.row + 1;
    }
    // SGR (m) and private modes (?25h/l, ?2004h/l) do not change the text grid.
  }

  private down(): void {
    this.row += 1;
    while (this.lines.length <= this.row) this.lines.push([]);
  }

  private line(): string[] {
    while (this.lines.length <= this.row) this.lines.push([]);
    return this.lines[this.row] as string[];
  }
}
