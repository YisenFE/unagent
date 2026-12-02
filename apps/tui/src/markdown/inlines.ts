/**
 * Inline markdown: bold, italic, strikethrough, inline code, links and
 * autolinks. The scanner is recursive so emphasis can nest (bold containing
 * italic or code), and backslash escapes keep punctuation literal.
 */

export type Span =
  | { kind: 'text'; text: string }
  | { kind: 'bold'; children: Span[] }
  | { kind: 'italic'; children: Span[] }
  | { kind: 'strike'; children: Span[] }
  | { kind: 'code'; text: string }
  | { kind: 'link'; text: string; url: string };

const PUNCTUATION = '!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~';

const pushText = (spans: Span[], text: string): void => {
  if (text === '') return;
  const last = spans.at(-1);
  if (last?.kind === 'text') last.text += text;
  else spans.push({ kind: 'text', text });
};

/** Finds the closing marker after `start`, skipping escaped chars and code spans. */
const findClose = (text: string, marker: string, start: number): number => {
  for (let i = start; i < text.length; i += 1) {
    if (text[i] === '\\') {
      i += 1;
      continue;
    }
    if (text.startsWith(marker, i)) return i;
  }
  return -1;
};

const readCodeSpan = (text: string, pos: number): { span: Span; next: number } | null => {
  const tickCount = (text.slice(pos).match(/^`+/) ?? [''])[0].length;
  if (tickCount === 0) return null;
  const marker = '`'.repeat(tickCount);
  const close = text.indexOf(marker, pos + tickCount);
  if (close === -1) return null;
  let inner = text.slice(pos + tickCount, close);
  // CommonMark: one leading/trailing space is stripped when the span is not all spaces.
  if (inner.length > 1 && inner.startsWith(' ') && inner.endsWith(' ')) inner = inner.slice(1, -1);
  return { span: { kind: 'code', text: inner.replace(/\n/g, ' ') }, next: close + tickCount };
};

const readLink = (text: string, pos: number): { span: Span; next: number } | null => {
  const closeBracket = findClose(text, ']', pos + 1);
  if (closeBracket === -1 || text[closeBracket + 1] !== '(') return null;
  const closeParen = findClose(text, ')', closeBracket + 2);
  if (closeParen === -1) return null;
  const label = text.slice(pos + 1, closeBracket);
  const destination = text.slice(closeBracket + 2, closeParen).trim();
  if (label === '' || destination === '' || /\s/.test(destination)) return null;
  return { span: { kind: 'link', text: label, url: destination }, next: closeParen + 1 };
};

const readAutolink = (text: string, pos: number): { span: Span; next: number } | null => {
  const close = text.indexOf('>', pos + 1);
  if (close === -1) return null;
  const candidate = text.slice(pos + 1, close);
  if (!/^https?:\/\/\S+$/.test(candidate)) return null;
  return { span: { kind: 'link', text: candidate, url: candidate }, next: close + 1 };
};

type EmphasisKind = 'bold' | 'italic' | 'strike';

const readEmphasis = (input: string, pos: number, size: number, kind: EmphasisKind, emit: (span: Span) => void): number | null => {
  const marker = input.slice(pos, pos + size);
  const close = findClose(input, marker, pos + size);
  if (close <= pos + size) return null;
  const inner = parseInlines(input.slice(pos + size, close));
  if (inner.length === 0) return null;
  emit(kind === 'bold' ? { kind: 'bold', children: inner } : kind === 'italic' ? { kind: 'italic', children: inner } : { kind: 'strike', children: inner });
  return close + size;
};

/** Tries every non-text construct at `pos`; returns the new position when one matched. */
const tryReadSpan = (input: string, pos: number, emit: (span: Span) => void): number | null => {
  const code = readCodeSpan(input, pos);
  if (code !== null) {
    emit(code.span);
    return code.next;
  }
  const char = input[pos] ?? '';
  const linked = char === '[' ? readLink(input, pos) : char === '<' ? readAutolink(input, pos) : null;
  if (linked !== null) {
    emit(linked.span);
    return linked.next;
  }
  if (input.startsWith('**', pos) || input.startsWith('__', pos)) return readEmphasis(input, pos, 2, 'bold', emit);
  if (input.startsWith('~~', pos)) return readEmphasis(input, pos, 2, 'strike', emit);
  if (char === '*' || char === '_') return readEmphasis(input, pos, 1, 'italic', emit);
  return null;
};

/** Parses inline markup until the end of the string. */
export const parseInlines = (input: string): Span[] => {
  const spans: Span[] = [];
  let buffer = '';
  let i = 0;

  const emit = (span: Span): void => {
    pushText(spans, buffer);
    buffer = '';
    spans.push(span);
  };

  while (i < input.length) {
    const char = input[i] ?? '';
    if (char === '\\' && PUNCTUATION.includes(input[i + 1] ?? '')) {
      buffer += input[i + 1];
      i += 2;
      continue;
    }
    const next = tryReadSpan(input, i, emit);
    if (next !== null) {
      i = next;
      continue;
    }
    buffer += char;
    i += 1;
  }

  pushText(spans, buffer);
  return spans;
};
