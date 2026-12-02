import type { Decoration } from './layout.ts';
import { styleSequence, type Style } from './style.ts';

/**
 * Renders a slash command confirmed from the menu as a "chip": the leading
 * "/" is removed from the layout and the command name is bold and accented.
 * Merely typing, highlighting a menu row, or partially matching never chips —
 * the original string stays visible until Enter/Tab confirms the selection.
 * The buffer itself keeps the literal `/name` text, so parsing and cursor
 * indices never change.
 */

const COMMAND_TOKEN = /^\/([A-Za-z][\w:-]*)/;

/** Whether the leading token still names the command that was confirmed from the menu. */
export const confirmedTokenMatches = (text: string, confirmed: string): boolean => {
  const match = COMMAND_TOKEN.exec(text);
  return match !== null && (match[1] ?? '').toLowerCase() === confirmed.toLowerCase();
};

/** Decorations for the confirmed leading command; [] for typed-but-unconfirmed text. */
export const commandDecorations = (text: string, style: Style, confirmed?: string): Decoration[] => {
  const match = COMMAND_TOKEN.exec(text);
  if (match === null || confirmed === undefined || !confirmedTokenMatches(text, confirmed)) return [];
  const name = match[1] ?? '';

  const decorations: Decoration[] = [{ start: 0, end: 1, skip: true }];
  if (style.enabled) {
    const bold = styleSequence('bold');
    const accent = styleSequence('cyan');
    decorations.push({
      start: 1,
      end: 1 + name.length,
      open: bold.open + accent.open,
      close: accent.close + bold.close,
    });
  }
  return decorations;
};
