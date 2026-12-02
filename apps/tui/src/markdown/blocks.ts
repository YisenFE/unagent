/**
 * Block-level parser for the GFM subset the TUI renders.
 *
 * The parser is streaming-friendly: the last block of an incomplete document
 * is flagged `open` (an unclosed fence, a table still receiving rows, a
 * paragraph without a trailing blank line). The stream coordinator commits
 * only closed blocks and keeps redrawing the open tail.
 */

export type Align = 'left' | 'center' | 'right';

export interface ListItem {
  /** Nesting depth derived from leading spaces (two spaces per level). */
  level: number;
  ordered: boolean;
  /** Marker number for ordered items. */
  number: number;
  task: 'todo' | 'done' | undefined;
  text: string;
}

export type Block =
  | { kind: 'heading'; level: number; text: string; open: boolean }
  | { kind: 'code'; lang: string; code: string; open: boolean }
  | { kind: 'quote'; lines: string[]; open: boolean }
  | { kind: 'list'; items: ListItem[]; open: boolean }
  | { kind: 'table'; header: string[]; align: Align[]; rows: string[][]; open: boolean }
  | { kind: 'hr' }
  | { kind: 'paragraph'; lines: string[]; open: boolean };

const FENCE_RE = /^(\s{0,3})(`{3,}|~{3,})\s*([^\n`]*)$/;
const HEADING_RE = /^\s{0,3}(#{1,6})(?:\s+(.*?))?\s*#*\s*$/;
const HR_RE = /^\s{0,3}(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/;
const QUOTE_RE = /^\s{0,3}>\s?(.*)$/;
const LIST_RE = /^(\s*)([-*+]|\d+[.)])(?:\s+(.*))?$/;
const TASK_RE = /^\[( |x|X)\]\s+(.*)$/;
const TABLE_SEP_CELL = /^\s*:?-{1,}:?\s*$/;

const isBlank = (line: string): boolean => line.trim() === '';
const looksLikeTableRow = (line: string): boolean => line.includes('|') && !isBlank(line);

interface FenceMatch {
  marker: string;
  lang: string;
}

const fenceMatch = (line: string): FenceMatch | null => {
  const match = FENCE_RE.exec(line);
  return match === null ? null : { marker: match[2] ?? '```', lang: (match[3] ?? '').trim().split(/\s+/)[0] ?? '' };
};

const closesFence = (line: string, marker: string): boolean => {
  const match = FENCE_RE.exec(line);
  if (match === null) return false;
  const ticks = match[2] ?? '';
  return ticks.charAt(0) === marker.charAt(0) && ticks.length >= marker.length && (match[3] ?? '').trim() === '';
};

const readHeading = (line: string): { level: number; text: string } | null => {
  const match = HEADING_RE.exec(line);
  return match === null ? null : { level: (match[1] ?? '#').length, text: (match[2] ?? '').trim() };
};

const readQuotePrefix = (line: string): string | null => {
  const match = QUOTE_RE.exec(line);
  return match === null ? null : (match[1] ?? '');
};

const readListItem = (line: string): ListItem | null => {
  const match = LIST_RE.exec(line);
  if (match === null) return null;
  const marker = match[2] ?? '-';
  const rest = match[3] ?? '';
  const ordered = /^\d+[.)]$/.test(marker);
  const task = TASK_RE.exec(rest);
  return {
    level: Math.min(4, Math.floor((match[1] ?? '').length / 2)),
    ordered,
    number: ordered ? Number.parseInt(marker, 10) : 0,
    task: task === null ? undefined : task[1]?.toLowerCase() === 'x' ? 'done' : 'todo',
    text: task === null ? rest.trim() : (task[2] ?? '').trim(),
  };
};

/** A table separator like `| --- | :--: | --: |`, with one cell per column. */
const tableSeparator = (line: string): Align[] | null => {
  const cells = splitRow(line);
  if (cells.length === 0 || cells.some((cell) => !TABLE_SEP_CELL.test(cell))) return null;
  return cells.map((cell): Align => {
    const trimmed = cell.trim();
    if (trimmed.startsWith(':') && trimmed.endsWith(':')) return 'center';
    if (trimmed.endsWith(':')) return 'right';
    return 'left';
  });
};

const startsTable = (line: string, next: string | undefined): boolean =>
  next !== undefined && looksLikeTableRow(line) && tableSeparator(next) !== null;

/** Splits a table row on unescaped pipes; `\\|` is restored as a literal pipe. */
export const splitRow = (line: string): string[] => {
  const PLACEHOLDER = '\u0000';
  const cells = line.trim().replace(/\|$/, '').replace(/^\|/, '').replace(/\\\|/g, PLACEHOLDER).split('|');
  return cells.map((cell) => cell.replaceAll(PLACEHOLDER, '|').trim());
};

interface CodeState {
  marker: string;
  lang: string;
  lines: string[];
}

type Predicate<T extends Block> = (block: Block | null) => block is T;
const isQuote: Predicate<Extract<Block, { kind: 'quote' }>> = (b): b is Extract<Block, { kind: 'quote' }> => b !== null && b.kind === 'quote';
const isList: Predicate<Extract<Block, { kind: 'list' }>> = (b): b is Extract<Block, { kind: 'list' }> => b !== null && b.kind === 'list';
const isTable: Predicate<Extract<Block, { kind: 'table' }>> = (b): b is Extract<Block, { kind: 'table' }> => b !== null && b.kind === 'table';

/** Parses (possibly truncated) markdown text into blocks. */
export const parseBlocks = (text: string): Block[] => {
  // A trailing newline is a line terminator, not a blank line that seals the block:
  // a streaming paragraph ending in "\n" must stay open until a real blank line arrives.
  const rows = text.split('\n');
  const lines = text.endsWith('\n') ? rows.slice(0, -1) : rows;
  const blocks: Block[] = [];
  // A container (not captured lets) so control-flow narrowing stays local and predictable.
  const state: { open: Block | null; code: CodeState | null } = { open: null, code: null };

  const seal = (): void => {
    const active = state.open;
    if (active !== null && active.kind !== 'hr') active.open = false;
    state.open = null;
  };

  /** Returns the open block when it matches, otherwise seals and opens a fresh one. */
  const reuseOrOpen = <T extends Block>(predicate: Predicate<T>, make: () => T): T => {
    if (predicate(state.open)) return state.open;
    seal();
    const block = make();
    blocks.push(block);
    state.open = block;
    return block;
  };

  /** Lines consumed while a fenced code block is open. */
  const stepInCode = (line: string): void => {
    const active = state.code;
    if (active === null) return;
    if (closesFence(line, active.marker)) {
      blocks.push({ kind: 'code', lang: active.lang, code: active.lines.join('\n'), open: false });
      state.open = null;
      state.code = null;
    } else {
      active.lines.push(line);
    }
  };

  /** Self-contained blocks that always end on the same line. Returns true when handled. */
  const stepSingleLine = (line: string): boolean => {
    const fence = fenceMatch(line);
    if (fence !== null) {
      seal();
      state.code = { ...fence, lines: [] };
      return true;
    }
    if (isBlank(line)) {
      seal();
      return true;
    }
    const heading = readHeading(line);
    if (heading !== null) {
      seal();
      blocks.push({ kind: 'heading', ...heading, open: false });
      return true;
    }
    if (HR_RE.test(line)) {
      seal();
      blocks.push({ kind: 'hr' });
      return true;
    }
    return false;
  };

  /** Flow blocks: quotes, lists, tables and paragraphs. Returns the next line index. */
  const stepFlowBlock = (line: string, index: number): number => {
    const quote = readQuotePrefix(line);
    if (quote !== null) {
      reuseOrOpen(isQuote, () => ({ kind: 'quote', lines: [], open: true })).lines.push(quote);
      return index + 1;
    }
    const item = readListItem(line);
    if (item !== null) {
      reuseOrOpen(isList, () => ({ kind: 'list', items: [], open: true })).items.push(item);
      return index + 1;
    }
    if (startsTable(line, lines[index + 1])) {
      const next = lines[index + 1] ?? '';
      reuseOrOpen(isTable, () => ({ kind: 'table', header: splitRow(line), align: tableSeparator(next) ?? [], rows: [], open: true }));
      return index + 2; // separator row is consumed
    }

    const active = state.open;
    if (active?.kind === 'table' && looksLikeTableRow(line)) {
      active.rows.push(splitRow(line));
    } else if (active?.kind === 'list' && /^\s+/.test(line)) {
      const last = active.items.at(-1);
      if (last !== undefined) last.text = `${last.text} ${line.trim()}`;
    } else if (active?.kind === 'paragraph') {
      active.lines.push(line);
    } else {
      seal();
      const block: Block = { kind: 'paragraph', lines: [line], open: true };
      blocks.push(block);
      state.open = block;
    }
    return index + 1;
  };

  let index = 0;
  while (index < lines.length) {
    const line = lines[index] ?? '';
    if (state.code !== null) {
      stepInCode(line);
      index += 1;
    } else if (stepSingleLine(line)) {
      index += 1;
    } else {
      index = stepFlowBlock(line, index);
    }
  }

  // An unterminated fence is emitted as an open code block so the tail renders.
  const tail = state.code;
  if (tail !== null) blocks.push({ kind: 'code', lang: tail.lang, code: tail.lines.join('\n'), open: true });
  return blocks;
};
