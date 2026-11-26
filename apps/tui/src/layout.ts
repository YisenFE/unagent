import { displayWidth, graphemeWidth, graphemes, splitAtWidth, stripAnsi, truncate } from './text.ts';

/**
 * A line that starts with this is cut at the width instead of wrapped (tool
 * calls and results). sanitize() strips it from untrusted text, so only the
 * renderer can set it.
 */
export const NO_WRAP = '\u001f';

export interface Layout {
  rows: string[];
  cursorRow: number;
  cursorCol: number;
}

/** Wraps (possibly styled) text to `width` columns; '\n' starts a new row. */
export const wrap = (text: string, width: number): string[] => {
  const rows: string[] = [];
  for (const line of text.split('\n')) {
    if (line.startsWith(NO_WRAP)) {
      rows.push(truncate(line.slice(NO_WRAP.length), width));
      continue;
    }
    let rest = line;
    for (;;) {
      const [head, tail] = splitAtWidth(rest, width);
      // A tail of escape codes only (e.g. a closing color) belongs to this row.
      if (stripAnsi(tail) === '') {
        rows.push(head + tail);
        break;
      }
      rows.push(head);
      rest = tail;
    }
  }
  return rows;
};

/**
 * Lays out the input buffer after a prompt, wrapping at `width` and indenting
 * continuation rows. Returns where the cursor (a UTF-16 index on a grapheme
 * boundary) lands, so the renderer can place the terminal cursor exactly.
 */
export const layoutInput = (prompt: string, indent: string, text: string, cursor: number, width: number): Layout => {
  const rows: string[] = [];
  const indentWidth = displayWidth(indent);
  let row = prompt;
  let col = displayWidth(prompt);
  let index = 0;
  let cursorRow = 0;
  let cursorCol = col;
  const newRow = (): void => {
    rows.push(row);
    row = indent;
    col = indentWidth;
  };
  const place = (): void => {
    if (index === cursor) {
      cursorRow = rows.length;
      cursorCol = col;
    }
  };
  for (const grapheme of graphemes(text)) {
    if (grapheme === '\n') {
      place();
      newRow();
      index += grapheme.length;
      continue;
    }
    const columns = graphemeWidth(grapheme);
    if (col + columns > width) newRow();
    place();
    row += grapheme;
    col += columns;
    index += grapheme.length;
  }
  place();
  if (cursorRow === rows.length && cursorCol >= width) {
    newRow();
    cursorRow = rows.length;
    cursorCol = indentWidth;
  }
  rows.push(row);
  return { rows, cursorRow, cursorCol };
};
