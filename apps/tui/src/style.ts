const CSI = '\u001b[';

const CODES = {
  bold: [1, 22],
  dim: [2, 22],
  italic: [3, 23],
  underline: [4, 24],
  strike: [9, 29],
  red: [31, 39],
  green: [32, 39],
  yellow: [33, 39],
  blue: [34, 39],
  magenta: [35, 39],
  cyan: [36, 39],
  white: [97, 39],
  gray: [90, 39],
  // Semantic selection background: a steady blue bar that reads on both dark and light themes.
  bgSelect: ['48;5;24', 49],
} as const satisfies Record<string, readonly [string | number, string | number]>;

export type Style = {
  /** Whether ANSI codes are emitted at all. */
  enabled: boolean;
} & Record<keyof typeof CODES, (text: string) => string>;

/** Raw opener/closer of one token, for styling a span inside `layoutInput` decorations. */
export const styleSequence = (name: keyof typeof CODES): { open: string; close: string } => {
  const [open, close] = CODES[name];
  return { open: `${CSI}${open}m`, close: `${CSI}${close}m` };
};

/** ANSI styling; with `enabled` false every function returns its input unchanged. */
export const createStyle = (enabled: boolean): Style =>
  ({
    enabled,
    ...Object.fromEntries(
      Object.entries(CODES).map(([name, [open, close]]) => [name, enabled ? (text: string) => `${CSI}${open}m${text}${CSI}${close}m` : (text: string) => text]),
    ),
  }) as Style;
