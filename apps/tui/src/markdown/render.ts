/**
 * Renders parsed markdown blocks into ANSI-styled rows that fit the TUI's
 * string-based screen: every row is a single line (no embedded newlines),
 * ANSI-aware wrapping keeps continuation rows indented, and tables degrade to
 * a stacked layout when the terminal is too narrow.
 */
import type { Style } from '../style.ts';
import { displayWidth, splitAtWidth, truncate } from '../text.ts';
import { parseBlocks, splitRow, type Align, type Block, type ListItem } from './blocks.ts';
import { parseInlines, type Span } from './inlines.ts';
import { highlightCode } from './highlight.ts';

const NO_LIMIT = Number.MAX_SAFE_INTEGER;
const BULLETS = ['•', '◦', '▪'];

const renderSpans = (spans: readonly Span[], style: Style): string =>
  spans
    .map((span): string => {
      switch (span.kind) {
        case 'text': return span.text;
        case 'bold': return style.bold(renderSpans(span.children, style));
        case 'italic': return style.italic(renderSpans(span.children, style));
        case 'strike': return style.strike(renderSpans(span.children, style));
        case 'code': return style.cyan(span.text);
        case 'link': return `${style.underline(style.blue(span.text))}${style.dim(` (${span.url})`)}`;
      }
    })
    .join('');

/** Wraps styled text at `width`, prefixing continuation rows with `indent`. */
const wrapIndent = (text: string, indent: string, width: number): string[] => {
  const budget = width === NO_LIMIT ? NO_LIMIT : Math.max(8, width - displayWidth(indent));
  const rows: string[] = [];
  let rest = text;
  let first = true;
  while (rest !== '') {
    const [head, tail] = splitAtWidth(rest, budget);
    rows.push((first ? '' : indent) + head);
    rest = tail;
    first = false;
  }
  return rows;
};

const renderHeading = (block: Extract<Block, { kind: 'heading' }>, style: Style, width: number): string[] => {
  const text = renderSpans(parseInlines(block.text), style);
  const styled = block.level === 1 ? style.underline(style.bold(style.cyan(text)))
    : block.level === 2 ? style.bold(style.cyan(text))
    : block.level === 3 ? style.bold(style.yellow(text))
    : style.bold(text);
  return wrapIndent(styled, '', width);
};

const renderParagraph = (lines: readonly string[], style: Style, width: number): string[] =>
  wrapIndent(renderSpans(parseInlines(lines.join(' ')), style), '', width);

const renderQuote = (block: Extract<Block, { kind: 'quote' }>, style: Style, width: number): string[] => {
  const bar = style.dim('│ ');
  return block.lines.flatMap((line) => wrapIndent(renderSpans(parseInlines(line), style), bar, width).map((row, i) => (i === 0 ? bar + row : row)));
};

const listMarker = (item: ListItem, style: Style): string => {
  if (item.task !== undefined) return item.task === 'done' ? style.green('☑') : style.yellow('☐');
  if (item.ordered) return style.cyan(`${item.number}.`);
  return style.cyan(BULLETS[item.level % BULLETS.length] ?? '•');
};

const renderList = (block: Extract<Block, { kind: 'list' }>, style: Style, width: number): string[] =>
  block.items.flatMap((item) => {
    const indent = '  '.repeat(item.level);
    const marker = `${listMarker(item, style)} `;
    const rows = wrapIndent(renderSpans(parseInlines(item.text), style), `${indent}   `, width);
    const first = rows.shift() ?? '';
    return [`${indent}${marker}${first}`, ...rows];
  });

const rule = (width: number, style: Style): string => style.dim('─'.repeat(Math.min(width === NO_LIMIT ? 40 : width, 40)));

const renderCode = (block: Extract<Block, { kind: 'code' }>, style: Style, width: number): string[] => {
  const highlighted = highlightCode(block.code, block.lang, style);
  const codeLines = highlighted.split('\n');
  const contentWidth = Math.max(0, ...codeLines.map((line) => displayWidth(line)));
  const boxWidth = Math.min(width === NO_LIMIT ? contentWidth + 4 : width, contentWidth + 4);
  const inner = Math.max(4, boxWidth - 4);
  const label = block.lang === '' ? '' : style.bold(block.lang);
  const top = style.dim(`┌─ ${label} ${'─'.repeat(Math.max(0, inner - displayWidth(block.lang) - 2))}┐`);
  const bottom = style.dim(`└${'─'.repeat(boxWidth - 2)}┘`);
  const body = codeLines.map((line) => `${style.dim('│')} ${truncate(line, inner)} `);
  return [top, ...body, ...(block.open ? [] : [bottom])];
};

const padCell = (text: string, colWidth: number, align: Align): string => {
  const gap = colWidth - displayWidth(text);
  if (gap <= 0) return text;
  if (align === 'right') return `${' '.repeat(gap)}${text}`;
  if (align === 'center') return `${' '.repeat(Math.floor(gap / 2))}${text}${' '.repeat(Math.ceil(gap / 2))}`;
  return `${text}${' '.repeat(gap)}`;
};

/** Narrow-width fallback: every cell becomes its own labeled row. */
const stackTable = (header: readonly string[], row: readonly string[], style: Style): string[] =>
  header.flatMap((name, i) => `${style.bold(name)}: ${row[i] ?? ''}`);

const renderTable = (block: Extract<Block, { kind: 'table' }>, style: Style, width: number): string[] => {
  const colCount = block.header.length;
  const widths = block.header.map((head, i) => Math.max(displayWidth(head), ...block.rows.map((row) => displayWidth(row[i] ?? ''))));
  const natural = 1 + widths.reduce((sum, w) => sum + w + 3, 0);
  if (width !== NO_LIMIT && natural > width) {
    const cap = Math.floor((width - 1 - colCount * 3) / colCount);
    if (cap < 4) return block.rows.flatMap((row) => stackTable(block.header, row, style));
    widths.forEach((w, i) => { widths[i] = Math.min(w, cap); });
  }
  const line = (left: string, mid: string, right: string, fill: string): string =>
    style.dim(`${left}${widths.map((w) => fill.repeat(w + 2)).join(mid)}${right}`);
  const row = (cells: readonly string[], aligns: readonly Align[], bold: boolean): string =>
    style.dim('│') + cells.map((cell, i) => ` ${padCell(truncate(bold ? style.bold(cell) : cell, widths[i] ?? 0), widths[i] ?? 0, aligns[i] ?? 'left')} `).join(style.dim('│')) + style.dim('│');
  return [
    line('┌', '┬', '┐', '─'),
    row(block.header, block.align, true),
    line('├', '┼', '┤', '─'),
    ...block.rows.map((cells) => row(cells, block.align, false)),
    line('└', '┴', '┘', '─'),
  ];
};

const renderBlock = (block: Block, style: Style, width: number): string[] => {
  switch (block.kind) {
    case 'heading': return renderHeading(block, style, width);
    case 'paragraph': return renderParagraph(block.lines, style, width);
    case 'quote': return renderQuote(block, style, width);
    case 'list': return renderList(block, style, width);
    case 'code': return renderCode(block, style, width);
    case 'table': return renderTable(block, style, width);
    case 'hr': return [rule(width, style)];
  }
};

/** Renders known blocks, inserting one blank row between blocks. */
export const renderBlockRows = (blocks: readonly Block[], style: Style, width: number): string[] => {
  const rows: string[] = [];
  blocks.forEach((block, index) => {
    if (index > 0) rows.push('');
    rows.push(...renderBlock(block, style, width));
  });
  return rows;
};

/**
 * Renders markdown text to display rows. `width` defaults to unlimited: the
 * screen layer wraps at the real terminal width, while callers that know the
 * width (streaming) get pre-wrapped, aligned tables and code boxes.
 */
export const renderMarkdown = (text: string, style: Style, width: number = NO_LIMIT): string[] =>
  renderBlockRows(parseBlocks(text), style, width);

/** Re-exported for tests and callers needing raw cell splitting. */
export { parseBlocks, splitRow };
export type { Align, Block };
