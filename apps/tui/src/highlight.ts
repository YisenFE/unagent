import type { Style } from './style.ts';
import { displayWidth, stripAnsi, truncate } from './text.ts';

/**
 * The single design language for every selectable list in the TUI: the active
 * row is a solid background bar with bold bright text, not just a colored
 * pointer. New pickers/menus must use {@link selectedRow} so the highlight
 * stays consistent (slash commands, /model tabs and items, approvals, agents,
 * the resume-session list, …).
 */

/** Right-pads with spaces until the visible text is exactly `width` columns. */
export const padRow = (text: string, width: number): string => {
  const missing = width - displayWidth(text);
  return missing > 0 ? text + ' '.repeat(missing) : text;
};

/**
 * Paints one full-width selection bar. ANSI nesting is intentionally removed:
 * the selected row is uniform bold-on-background, which keeps contrast and
 * avoids one segment's foreground reset dropping the outer bright color.
 */
export const selectedRow = (content: string, width: number, style: Style): string => {
  const plain = truncate(stripAnsi(content), width);
  return style.bgSelect(style.bold(style.white(padRow(plain, width))));
};

/** Active tab/chip: the same background token, sized to its label plus one-cell padding. */
export const selectedChip = (label: string, style: Style): string =>
  style.bgSelect(style.bold(style.white(` ${stripAnsi(label)} `)));
