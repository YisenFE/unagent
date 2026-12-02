import type { Key } from 'node:readline';

/**
 * Node's readline parser does not understand CSI-u ("kitty keyboard")
 * sequences such as `ESC[13;2u` for Shift+Enter: it surfaces them as an
 * unnamed key while preserving the raw sequence on `key.sequence`. Normalize
 * the small subset we rely on so enhanced keyboards behave the same in every
 * terminal that emits these codes.
 */

const ESC = '\u001b';
const CSI_U = new RegExp(`^${ESC}\\[([0-9:;]+)u$`);

export interface NormalizedKey {
  name: string;
  str: string | undefined;
  ctrl: boolean;
  meta: boolean;
  shift: boolean;
}

const NAMED_CODES: Record<number, string> = {
  9: 'tab',
  13: 'return',
  27: 'escape',
  127: 'backspace',
};

interface CsiU {
  code: number;
  shift: boolean;
  alt: boolean;
  ctrl: boolean;
}

const parseCsiU = (sequence: string | undefined): CsiU | null => {
  if (sequence === undefined) return null;
  const match = CSI_U.exec(sequence);
  if (match === null) return null;
  const groups = (match[1] ?? '').split(';');
  const code = Number.parseInt((groups[0] ?? '').split(':')[0] ?? '', 10);
  if (!Number.isFinite(code)) return null;
  // Modifier is 1 + bit mask: shift=1, alt=2, ctrl=4.
  const modifier = Number.parseInt((groups[1] ?? '1').split(':')[0] ?? '1', 10);
  const bits = Number.isFinite(modifier) ? modifier - 1 : 0;
  return { code, shift: (bits & 1) !== 0, alt: (bits & 2) !== 0, ctrl: (bits & 4) !== 0 };
};

/** CSI-u encodes printable runes by code point; turn them back into a character/key name. */
const printableKey = (parsed: CsiU): NormalizedKey => {
  let text = String.fromCodePoint(parsed.code);
  if (parsed.shift && text >= 'a' && text <= 'z') text = text.toUpperCase();
  return {
    name: text.toLowerCase(),
    str: parsed.ctrl ? undefined : text,
    ctrl: parsed.ctrl,
    meta: parsed.alt,
    shift: parsed.shift,
  };
};

/** Returns the key with CSI-u sequences translated; ordinary keys pass through unchanged. */
export const normalizeKeypress = (str: string | undefined, key: Key | undefined): NormalizedKey => {
  const fallback: NormalizedKey = {
    name: key?.name ?? '',
    str,
    ctrl: key?.ctrl === true,
    meta: key?.meta === true,
    shift: key?.shift === true,
  };
  const parsed = parseCsiU(key?.sequence);
  if (parsed === null) return fallback;
  const named = NAMED_CODES[parsed.code];
  if (named !== undefined) {
    return { name: named, str: named === 'return' ? '\r' : undefined, ctrl: parsed.ctrl, meta: parsed.alt, shift: parsed.shift };
  }
  return parsed.code >= 32 ? printableKey(parsed) : fallback;
};

/** Shift+Enter inserts a newline instead of submitting. */
export const isShiftReturn = (key: Pick<NormalizedKey, 'name' | 'shift'>): boolean =>
  key.shift && (key.name === 'return' || key.name === 'enter');
