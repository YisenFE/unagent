import type { Writable } from 'node:stream';
import type { Style } from './style.ts';
import { displayWidth, sanitize, truncate } from './text.ts';

/**
 * Startup header: an original animated pixel mascot beside model/session/cwd
 * facts, in a Claude-Code-style bordered card. Rendering is pure so tests can
 * assert the content without timers or a TTY.
 */

type Rgb = readonly [number, number, number];

const PALETTE = {
  B: [56, 189, 248],
  D: [2, 132, 199],
  K: [12, 74, 110],
  W: [240, 249, 255],
  P: [15, 23, 42],
  A: [244, 114, 182],
  Y: [251, 191, 36],
} as const satisfies Record<string, Rgb>;

const W = 16;
const H = 12;
type Cell = keyof typeof PALETTE | null;

type SetCell = (x: number, y: number, cell: Cell) => void;

const drawEyes = (set: SetCell, blink: boolean): void => {
  if (blink) {
    for (let x = 4; x <= 6; x += 1) set(x, 6, 'K');
    for (let x = 9; x <= 11; x += 1) set(x, 6, 'K');
    return;
  }
  for (let y = 5; y <= 6; y += 1) {
    for (let x = 4; x <= 6; x += 1) set(x, y, 'W');
    for (let x = 9; x <= 11; x += 1) set(x, y, 'W');
  }
  set(5, 5, 'P');
  set(5, 6, 'P');
  set(10, 5, 'P');
  set(10, 6, 'P');
};

/** Builds one mascot frame; `blink` closes the eyes, `sparkle` recolors the antenna tip. */
export const pixelMascot = (blink = false, sparkle = false): Cell[][] => {
  const grid: Cell[][] = Array.from({ length: H }, () => Array<Cell>(W).fill(null));
  const set: SetCell = (x, y, cell) => {
    if (y >= 0 && y < H && x >= 0 && x < W) grid[y]![x] = cell;
  };
  set(7, 0, sparkle ? 'Y' : 'A');
  set(8, 0, sparkle ? 'Y' : 'A');
  set(7, 1, 'K');
  set(8, 1, 'K');
  for (let y = 5; y <= 7; y += 1) {
    set(1, y, 'D');
    set(14, y, 'D');
  }
  for (let y = 3; y <= 10; y += 1) for (let x = 2; x <= 13; x += 1) set(x, y, 'B');
  for (let x = 3; x <= 12; x += 1) {
    set(x, 2, 'B');
    set(x, 11, 'D');
  }
  drawEyes(set, blink);
  set(3, 8, 'A');
  set(12, 8, 'A');
  for (let x = 6; x <= 9; x += 1) set(x, 9, 'K');
  return grid;
};

const fg = (cell: keyof typeof PALETTE): string => `\u001b[38;2;${PALETTE[cell].join(';')}m`;
const bg = (cell: keyof typeof PALETTE): string => `\u001b[48;2;${PALETTE[cell].join(';')}m`;
const RESET = '\u001b[0m';

/**
 * Packs two pixel rows into one terminal row with half blocks (▀/▄), doubling
 * vertical resolution. With color disabled it degrades to a █ silhouette.
 */
export const mascotRow = (grid: readonly (readonly Cell[])[], pair: number, style: Style): string => {
  const topY = pair * 2;
  const bottomY = topY + 1;
  let row = '';
  for (let x = 0; x < W; x += 1) {
    const top = grid[topY]?.[x] ?? null;
    const bottom = grid[bottomY]?.[x] ?? null;
    if (!style.enabled) {
      row += top === null && bottom === null ? ' ' : '█';
      continue;
    }
    if (top === null && bottom === null) row += ' ';
    else if (bottom === null) row += `${fg(top ?? 'B')}▀${RESET}`;
    else if (top === null) row += `${fg(bottom)}▄${RESET}`;
    else if (top === bottom) row += `${fg(top)}█${RESET}`;
    else row += `${fg(top)}${bg(bottom)}▀${RESET}`;
  }
  return row;
};

const mascotLines = (frame: number, style: Style): string[] => {
  // Blink on roughly every fourth frame; alternate the antenna sparkle otherwise.
  const blink = frame % 5 === 3;
  const sparkle = frame % 2 === 0;
  const grid = pixelMascot(blink, sparkle);
  return Array.from({ length: H / 2 }, (_, pair) => mascotRow(grid, pair, style));
};

export interface HeaderData {
  cwd: string;
  model?: string | undefined;
  sessionId?: string | undefined;
  frame?: number;
}

const padTo = (text: string, width: number): string => {
  const missing = width - displayWidth(text);
  return missing > 0 ? text + ' '.repeat(missing) : text;
};

/** Narrow terminals get a two-line header instead of the bordered card. */
const compactHeader = (data: HeaderData, style: Style, width: number): string[] => [
  truncate(`${style.magenta('✻')} ${style.bold('unAgent')} ${style.dim(sanitize(data.model ?? 'connecting…'))}`, width),
  truncate(style.dim(sanitize(data.cwd)), width),
];

/** The static header card committed to scrollback after the intro. */
export const renderHeader = (data: HeaderData, style: Style, width: number): string[] => {
  if (width < 56) return compactHeader(data, style, width);
  const boxWidth = Math.min(width, 82);
  const innerWidth = boxWidth - 4;
  const textWidth = innerWidth - W - 2;
  const id = data.sessionId === undefined ? 'new session' : data.sessionId;
  const facts = [
    `${style.bold(style.white('unAgent'))}`,
    style.dim('agentic terminal · / for commands'),
    `${style.cyan('model')}   ${style.bold(sanitize(data.model ?? 'connecting…'))}`,
    `${style.gray('session')} ${style.gray(sanitize(id))}`,
    `${style.blue('cwd')}     ${sanitize(data.cwd)}`,
    style.dim('Shift+Enter newline · ↑ history · Ctrl-C twice exit'),
  ].map((line) => truncate(line, textWidth));
  const logo = mascotLines(data.frame ?? 0, style);
  const top = style.dim(`╭${'─'.repeat(boxWidth - 2)}╮`);
  const bottom = style.dim(`╰${'─'.repeat(boxWidth - 2)}╯`);
  const rows = [top];
  for (let i = 0; i < logo.length; i += 1) {
    const content = `${logo[i] ?? ''}  ${facts[i] ?? ''}`;
    rows.push(style.dim('│') + ` ${padTo(content, innerWidth)} ` + style.dim('│'));
  }
  rows.push(bottom);
  return rows.map((row) => truncate(row, boxWidth));
};

/** The single gray line left on exit: a runnable resume command carrying this session id. */
export const farewellLine = (sessionId: string | undefined, style: Style): string => {
  if (sessionId === undefined) return '';
  if (!style.enabled) return `session ${sessionId} · unagent resume ${sessionId}`;
  return `${style.gray('↳ unagent resume ')}${style.bold(style.gray(sessionId))}`;
};

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Plays a short in-place pixel animation, then erases every frame so the committed header can print. */
export const playPixelIntro = async (out: Writable, data: HeaderData, style: Style, width: number): Promise<void> => {
  if (style.enabled !== true) return;
  const FRAMES = 12;
  const FRAME_MS = 70;
  let lineCount = 0;
  out.write('\u001b[?25l');
  for (let frame = 0; frame < FRAMES; frame += 1) {
    const lines = renderHeader({ ...data, frame }, style, width);
    if (frame > 0) out.write(`\r\u001b[${lineCount}A\u001b[J`);
    out.write(lines.join('\r\n') + '\r\n');
    lineCount = lines.length;
    await wait(FRAME_MS);
  }
  out.write(`\r\u001b[${lineCount}A\u001b[J\u001b[?25h`);
};
