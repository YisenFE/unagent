/**
 * YAML frontmatter of SKILL.md and command files. These are small and flat
 * in practice (`key: value`, quoted strings, booleans, an indented map such
 * as `metadata:`, folded `>` / literal `|` blocks), so this reads that subset
 * instead of pulling in a YAML parser. Anything else is kept as text.
 */
export type FrontValue = string | boolean | Record<string, string>;

export interface Frontmatter {
  data: Record<string, FrontValue>;
  body: string;
}

const unquote = (value: string): string => {
  const trimmed = value.trim();
  if (trimmed.length >= 2 && ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'")))) {
    const inner = trimmed.slice(1, -1);
    return trimmed.startsWith('"') ? inner.replace(/\\"/g, '"').replace(/\\n/g, '\n') : inner.replace(/''/g, "'");
  }
  return trimmed;
};

const scalar = (value: string): string | boolean => {
  const text = unquote(value);
  if (value.trim() === 'true') return true;
  if (value.trim() === 'false') return false;
  return text;
};

const indentOf = (line: string): number => line.length - line.trimStart().length;

/** Lines indented deeper than `indent`, starting at `start`. */
const block = (lines: readonly string[], start: number, indent: number): string[] => {
  const out: string[] = [];
  for (let i = start; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    if (line.trim() !== '' && indentOf(line) <= indent) break;
    out.push(line);
  }
  return out;
};

/** `>` joins lines with spaces, `|` keeps them; both drop the common indent. */
const multiline = (style: string, lines: readonly string[]): string => {
  const text = lines.map((line) => line.trim());
  return (style.startsWith('|') ? text.join('\n') : text.join(' ').replace(/\s+/g, ' ')).trim();
};

const nestedMap = (lines: readonly string[]): Record<string, string> => {
  const map: Record<string, string> = {};
  for (const line of lines) {
    const match = /^\s+([\w.-]+):\s*(.*)$/.exec(line);
    if (match?.[1] !== undefined) map[match[1]] = unquote(match[2] ?? '');
  }
  return map;
};

/** Splits `---` frontmatter from the body; a file without it has empty data. */
export const parseFrontmatter = (text: string): Frontmatter => {
  const normalized = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const match = /^---\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(normalized);
  if (match === null) return { data: {}, body: normalized };
  const lines = (match[1] ?? '').split('\n');
  const data: Record<string, FrontValue> = {};
  for (let i = 0; i < lines.length; i += 1) {
    const entry = /^([\w.-]+):\s*(.*)$/.exec(lines[i] ?? '');
    if (entry?.[1] === undefined) continue;
    const [, key, raw = ''] = entry;
    const rest = block(lines, i + 1, 0);
    if (/^[>|][+-]?\s*$/.test(raw)) data[key] = multiline(raw, rest);
    else if (raw.trim() === '' && rest.some((line) => line.trim() !== '')) data[key] = nestedMap(rest);
    else data[key] = scalar(raw);
    i += rest.length;
  }
  return { data, body: normalized.slice(match[0].length) };
};

export const text = (value: FrontValue | undefined): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined);
