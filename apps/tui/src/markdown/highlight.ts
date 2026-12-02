/**
 * Dependency-free syntax highlighter. It is a tokenizer, not a real parser:
 * comments, strings, numbers, keywords and function calls are painted per
 * language family. Unknown languages fall back to generic heuristics, and
 * styling is disabled entirely when the terminal has no color.
 */
import type { Style } from '../style.ts';

type TokenKind = 'comment' | 'string' | 'number' | 'keyword' | 'function' | 'plain';

interface LangSpec {
  keywords: ReadonlySet<string>;
  lineComment: readonly string[];
  blockComment: readonly [string, string] | null;
  quotes: readonly string[];
}

interface Token {
  kind: TokenKind;
  text: string;
}

const KEYWORDS = {
  js: ['const', 'let', 'var', 'function', 'return', 'if', 'else', 'for', 'while', 'do', 'switch', 'case', 'break', 'continue', 'new', 'class', 'extends', 'import', 'export', 'from', 'default', 'async', 'await', 'try', 'catch', 'finally', 'throw', 'typeof', 'instanceof', 'in', 'of', 'this', 'super', 'static', 'get', 'set', 'yield', 'void', 'delete', 'interface', 'type', 'enum', 'implements', 'readonly', 'public', 'private', 'protected', 'namespace', 'declare', 'as', 'satisfies', 'keyof', 'infer'],
  py: ['def', 'return', 'if', 'elif', 'else', 'for', 'while', 'break', 'continue', 'import', 'from', 'as', 'class', 'try', 'except', 'finally', 'raise', 'with', 'lambda', 'yield', 'global', 'nonlocal', 'pass', 'assert', 'del', 'in', 'is', 'not', 'and', 'or', 'async', 'await'],
  go: ['func', 'return', 'if', 'else', 'for', 'range', 'switch', 'case', 'default', 'break', 'continue', 'package', 'import', 'type', 'struct', 'interface', 'map', 'chan', 'go', 'defer', 'select', 'var', 'const', 'nil', 'true', 'false'],
  rust: ['fn', 'let', 'mut', 'const', 'static', 'if', 'else', 'for', 'while', 'loop', 'match', 'return', 'break', 'continue', 'struct', 'enum', 'trait', 'impl', 'pub', 'use', 'mod', 'crate', 'self', 'super', 'as', 'in', 'ref', 'move', 'async', 'await', 'dyn', 'where', 'type', 'unsafe'],
  java: ['public', 'private', 'protected', 'class', 'interface', 'enum', 'static', 'final', 'void', 'int', 'long', 'double', 'boolean', 'char', 'byte', 'short', 'float', 'new', 'return', 'if', 'else', 'for', 'while', 'do', 'switch', 'case', 'break', 'continue', 'import', 'package', 'try', 'catch', 'finally', 'throw', 'throws', 'this', 'super', 'extends', 'implements', 'instanceof'],
  c: ['int', 'long', 'short', 'char', 'float', 'double', 'void', 'unsigned', 'signed', 'const', 'static', 'struct', 'union', 'enum', 'typedef', 'return', 'if', 'else', 'for', 'while', 'do', 'switch', 'case', 'break', 'continue', 'goto', 'sizeof', 'include', 'define', 'new', 'delete', 'class', 'public', 'private', 'protected', 'virtual', 'namespace', 'using', 'template', 'typename', 'auto'],
  bash: ['if', 'then', 'else', 'elif', 'fi', 'for', 'while', 'do', 'done', 'case', 'esac', 'function', 'return', 'export', 'local', 'readonly', 'unset', 'shift', 'source', 'in', 'echo', 'cd', 'exit'],
  sql: ['select', 'from', 'where', 'insert', 'into', 'values', 'update', 'set', 'delete', 'create', 'table', 'alter', 'drop', 'join', 'left', 'right', 'inner', 'outer', 'on', 'group', 'by', 'order', 'having', 'limit', 'offset', 'as', 'and', 'or', 'not', 'null', 'is', 'in', 'like', 'between', 'primary', 'key', 'index', 'distinct', 'count', 'sum', 'avg'],
};

const LITERALS = ['true', 'false', 'null', 'undefined', 'nil', 'none', 'yes', 'no', 'on', 'off'];

const spec = (keywords: readonly string[], lineComment: readonly string[], blockComment: readonly [string, string] | null, quotes: readonly string[]): LangSpec => ({
  keywords: new Set([...keywords, ...LITERALS]),
  lineComment,
  blockComment,
  quotes,
});

const LANGS: Record<string, LangSpec> = {
  js: spec(KEYWORDS.js, ['//'], ['/*', '*/'], ['"', "'", '`']),
  ts: spec(KEYWORDS.js, ['//'], ['/*', '*/'], ['"', "'", '`']),
  python: spec(KEYWORDS.py, ['#'], null, ['"', "'"]),
  go: spec(KEYWORDS.go, ['//'], ['/*', '*/'], ['"', '`']),
  rust: spec(KEYWORDS.rust, ['//'], ['/*', '*/'], ['"']),
  java: spec(KEYWORDS.java, ['//'], ['/*', '*/'], ['"', "'"]),
  c: spec(KEYWORDS.c, ['//'], ['/*', '*/'], ['"', "'"]),
  bash: spec(KEYWORDS.bash, ['#'], null, ['"', "'"]),
  json: spec(['true', 'false', 'null'], [], null, ['"']),
  yaml: spec(LITERALS, ['#'], null, ['"', "'"]),
  sql: spec(KEYWORDS.sql, ['--'], ['/*', '*/'], ["'"]),
  html: spec([], [], ['<!--', '-->'], ['"', "'"]),
};

const ALIASES: Record<string, string> = {
  javascript: 'js', jsx: 'js', mjs: 'js', cjs: 'js', typescript: 'ts', tsx: 'ts', mts: 'ts',
  py: 'python', python3: 'python', sh: 'bash', shell: 'bash', zsh: 'bash', yml: 'yaml',
  rs: 'rust', cpp: 'c', cc: 'c', cxx: 'c', hpp: 'c', h: 'c', xml: 'html', vue: 'html',
  dockerfile: 'bash', docker: 'bash',
};

/** Prose-like languages where token painting would only add noise. */
const PLAIN_LANGS = new Set(['markdown', 'md', 'mdx', 'text', 'plaintext', 'txt']);

const GENERIC: LangSpec = spec([], ['//', '#'], ['/*', '*/'], ['"', "'", '`']);

const resolveLang = (lang: string): LangSpec => LANGS[ALIASES[lang.toLowerCase()] ?? lang.toLowerCase()] ?? GENERIC;

const isIdentStart = (char: string): boolean => /[A-Za-z_$]/.test(char);
const isDigit = (char: string): boolean => char >= '0' && char <= '9';

const readWhitespace = (code: string, start: number): Token | null => {
  if (!/\s/.test(code[start] ?? '')) return null;
  const next = code.slice(start).search(/\S/);
  return { kind: 'plain', text: code.slice(start, next === -1 ? code.length : start + next) };
};

const readBlockComment = (code: string, start: number, lang: LangSpec): Token | null => {
  if (lang.blockComment === null || !code.startsWith(lang.blockComment[0], start)) return null;
  const close = code.indexOf(lang.blockComment[1], start + lang.blockComment[0].length);
  return { kind: 'comment', text: code.slice(start, close === -1 ? code.length : close + lang.blockComment[1].length) };
};

const readLineComment = (code: string, start: number, lang: LangSpec): Token | null => {
  const marker = lang.lineComment.find((candidate) => code.startsWith(candidate, start));
  if (marker === undefined) return null;
  const end = code.indexOf('\n', start);
  return { kind: 'comment', text: code.slice(start, end === -1 ? code.length : end) };
};

const readString = (code: string, start: number, lang: LangSpec): Token | null => {
  const quote = lang.quotes.find((candidate) => code.startsWith(candidate, start));
  if (quote === undefined) return null;
  let end = start + quote.length;
  while (end < code.length && code[end] !== quote) {
    if (code[end] === '\\') end += 1;
    end += 1;
  }
  return { kind: 'string', text: code.slice(start, Math.min(end + 1, code.length)) };
};

const readNumber = (code: string, start: number): Token | null => {
  if (!isDigit(code[start] ?? '')) return null;
  const match = /^[0-9][0-9a-zA-Z_.]*/.exec(code.slice(start));
  return { kind: 'number', text: match?.[0] ?? (code[start] ?? '') };
};

const readIdent = (code: string, start: number, lang: LangSpec): Token | null => {
  if (!isIdentStart(code[start] ?? '')) return null;
  const match = /^[A-Za-z_$][\w$]*/.exec(code.slice(start));
  const word = match?.[0] ?? (code[start] ?? '');
  let cursor = start + word.length;
  while (code[cursor] === ' ' || code[cursor] === '\t') cursor += 1;
  const kind: TokenKind = lang.keywords.has(word) ? 'keyword' : code[cursor] === '(' ? 'function' : 'plain';
  return { kind, text: word };
};

/** Tokenizes the whole buffer so block comments can span multiple lines. */
const tokenize = (code: string, lang: LangSpec): Token[] => {
  const tokens: Token[] = [];
  let i = 0;
  const readers: ((start: number) => Token | null)[] = [
    (start) => readWhitespace(code, start),
    (start) => readBlockComment(code, start, lang),
    (start) => readLineComment(code, start, lang),
    (start) => readString(code, start, lang),
    (start) => readNumber(code, start),
    (start) => readIdent(code, start, lang),
  ];
  while (i < code.length) {
    const token = readers.map((read) => read(i)).find((candidate) => candidate !== null);
    if (token === undefined) {
      tokens.push({ kind: 'plain', text: code[i] ?? '' });
      i += 1;
    } else {
      tokens.push(token);
      i += token.text.length;
    }
  }
  return tokens;
};

const paint = (token: Token, style: Style): string => {
  switch (token.kind) {
    case 'comment': return style.gray(style.italic(token.text));
    case 'string': return style.green(token.text);
    case 'number': return style.yellow(token.text);
    case 'keyword': return style.magenta(style.bold(token.text));
    case 'function': return style.cyan(token.text);
    default: return token.text;
  }
};

/** Highlights source code; returns the input unchanged when color is off or for prose languages. */
export const highlightCode = (code: string, lang: string, style: Style): string => {
  if (!style.enabled || PLAIN_LANGS.has(lang.toLowerCase())) return code;
  return tokenize(code, resolveLang(lang)).map((token) => paint(token, style)).join('');
};
