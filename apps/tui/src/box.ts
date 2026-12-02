import { padRow } from './highlight.ts';
import type { Style } from './style.ts';
import { truncate } from './text.ts';

/**
 * Minimal box-drawing kit for the framed panels under the status rows (the
 * agents panel today). Same shape as the /model menu: a dim border, one space
 * of padding on each side, content cut to the body width. Borders are always
 * dim so the content keeps the attention.
 */

/** Very wide terminals keep a panel readable instead of stretching it across the screen. */
export const BOX_MAX = 110;

/** Horizontal span between the two corners, never negative (tiny terminals). */
const span = (width: number): string => '─'.repeat(Math.max(0, width - 2));

/** ╭───╮ */
export const boxTop = (width: number, style: Style): string => style.dim(`╭${span(width)}╮`);

/** ╰───╯ */
export const boxBottom = (width: number, style: Style): string => style.dim(`╰${span(width)}╯`);

/** ├───┤: a full-width rule between sections of the box. */
export const boxRule = (width: number, style: Style): string => style.dim(`├${span(width)}┤`);

/**
 * │ content │ with the content padded (or truncated) to exactly `width - 4`
 * columns: one border column, one space, the body, one space, one border.
 */
export const boxRow = (content: string, width: number, style: Style): string => {
  const inner = Math.max(0, width - 4);
  // truncate() always keeps one grapheme plus an ellipsis, which would overflow a sliver of a body.
  const text = inner < 2 ? '' : truncate(content, inner);
  return `${style.dim('│')} ${padRow(text, inner)} ${style.dim('│')}`;
};
