const CSI = '\u001b[';

const CODES = {
  bold: [1, 22],
  dim: [2, 22],
  italic: [3, 23],
  red: [31, 39],
  green: [32, 39],
  yellow: [33, 39],
  blue: [34, 39],
  magenta: [35, 39],
  cyan: [36, 39],
  gray: [90, 39],
} as const;

export type Style = Record<keyof typeof CODES, (text: string) => string>;

/** ANSI styling; with `enabled` false every function returns its input unchanged. */
export const createStyle = (enabled: boolean): Style =>
  Object.fromEntries(
    Object.entries(CODES).map(([name, [open, close]]) => [name, enabled ? (text: string) => `${CSI}${open}m${text}${CSI}${close}m` : (text: string) => text]),
  ) as Style;
