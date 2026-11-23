const ESC = '\u001b';
const ANSI = new RegExp(`${ESC}\\[[0-9;?]*[@-~]`, 'g');
const ANSI_SPLIT = new RegExp(`(${ESC}\\[[0-9;?]*[@-~])`);
const C = (code: number): string => String.fromCharCode(code);
/** C0 and C1 control characters except newline (tabs are expanded first). */
const CONTROL = new RegExp(`[${C(0)}-${C(9)}${C(11)}-${C(31)}${C(127)}-${C(159)}]`, 'g');

export const stripAnsi = (text: string): string => text.replace(ANSI, '');

/**
 * Makes untrusted text (model output, tool output, arguments) safe to print:
 * escape sequences and control characters could otherwise move the cursor,
 * clear the screen or change the window title.
 */
export const sanitize = (text: string): string => stripAnsi(text).replace(/\t/g, '  ').replace(/\r\n?/g, '\n').replace(CONTROL, '');

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/** User-perceived characters; a CJK character, an emoji family or "e + accent" is one grapheme. */
export const graphemes = (text: string): string[] => Array.from(segmenter.segment(text), (part) => part.segment);

/** East Asian wide/fullwidth blocks and emoji blocks. */
const WIDE_RANGES: readonly (readonly [number, number])[] = [
  [0x1100, 0x115f], [0x2e80, 0x303e], [0x3041, 0x33ff], [0x3400, 0x4dbf], [0x4e00, 0x9fff],
  [0xa000, 0xa4cf], [0xac00, 0xd7a3], [0xf900, 0xfaff], [0xfe30, 0xfe4f], [0xff00, 0xff60],
  [0xffe0, 0xffe6], [0x1f1e6, 0x1f1ff], [0x1f300, 0x1f64f], [0x1f680, 0x1f6ff], [0x1f900, 0x1f9ff],
  [0x1fa70, 0x1faff], [0x20000, 0x3fffd],
];
const COMBINING_MARK = /^[\p{Mn}\p{Me}]$/u;

/** Combining marks, zero-width spaces/joiners, word joiner and variation selectors. */
const isZeroWidth = (char: string, code: number): boolean =>
  COMBINING_MARK.test(char) || (code >= 0x200b && code <= 0x200f) || code === 0x2060 || (code >= 0xfe00 && code <= 0xfe0f);

/** Terminal columns taken by one code point. */
export const charWidth = (char: string): number => {
  const code = char.codePointAt(0) ?? 0;
  if (isZeroWidth(char, code)) return 0;
  return WIDE_RANGES.some(([low, high]) => code >= low && code <= high) ? 2 : 1;
};

/** Columns taken by one grapheme: the widest code point in it (ZWJ emoji sequences render as one wide glyph). */
export const graphemeWidth = (grapheme: string): number => {
  let width = 0;
  for (const char of grapheme) width = Math.max(width, charWidth(char));
  return width;
};

export const displayWidth = (text: string): number => graphemes(stripAnsi(text)).reduce((sum, grapheme) => sum + graphemeWidth(grapheme), 0);

/** Graphemes and whole escape sequences, so splitting never cuts either. */
const tokens = (text: string): string[] => text.split(ANSI_SPLIT).flatMap((part, index) => (index % 2 === 1 ? [part] : graphemes(part)));

/** Splits so the head is at most `max` columns wide; the head always takes at least one grapheme. */
export const splitAtWidth = (text: string, max: number): [string, string] => {
  const parts = tokens(text);
  let head = '';
  let width = 0;
  for (const [index, token] of parts.entries()) {
    const tokenWidth = token.startsWith(ESC) ? 0 : graphemeWidth(token);
    if (width + tokenWidth > max && width > 0) return [head, parts.slice(index).join('')];
    head += token;
    width += tokenWidth;
  }
  return [head, ''];
};

/** Cuts to `max` columns. Styled text gets a reset so a color opened before the cut never bleeds into the next row. */
export const truncate = (text: string, max: number): string => {
  if (displayWidth(text) <= max) return text;
  const head = splitAtWidth(text, Math.max(1, max - 1))[0];
  return text.includes(ESC) ? `${head}${ESC}[0m…` : `${head}…`;
};
