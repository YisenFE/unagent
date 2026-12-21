import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, resolve, sep } from 'node:path';
import type { ApprovalGuard } from '@unagent/contracts';

/**
 * Best-effort detection of rm/rmdir commands targeting Claude Code-style
 * critical paths: filesystem root, top-level directories, home, and the
 * working directory with its ancestors. Lexical check only, not a shell
 * parser: it can miss obfuscated commands, so it is a prompt guard and
 * never a replacement for the OS sandbox.
 */

export interface CommandGuardOptions {
  cwd: string;
  home?: string;
}

const ASSIGNMENT_RE = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/;
const COMMAND_WORDS = new Set(['sudo', 'doas', 'command', 'env', 'nohup', 'time', 'nice', 'exec', 'busybox', 'setpriv']);
const VALUE_OPTIONS = new Set(['-u', '--user', '-n', '--adjustment', '-C', '--chdir']);
const SEPARATORS = new Set([';', '&', '|', '\n']);
const TOKEN_RE = /(?:\\.|'[^']*'|"[^"]*"|\S)+/g;
const SENTINEL = '\u0000';

const unquote = (token: string): string => {
  const single = token.length >= 2 && token.startsWith("'") && token.endsWith("'");
  if (single) return token.slice(1, -1);
  const double = token.length >= 2 && token.startsWith('"') && token.endsWith('"');
  const inner = token.slice(1, -1);
  return double ? inner.replace(/\\(.)/g, '$1') : token.replace(/\\(.)/g, '$1');
};

const tokenize = (segment: string): string[] => (segment.match(TOKEN_RE) ?? []).map(unquote);

/** Splits a compound command on unquoted shell separators. */
const splitSegments = (command: string): string[] => {
  const segments: string[] = [];
  let start = 0;
  let quote: string | null = null;
  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i];
    if (ch === undefined) continue;
    if (quote !== null) { if (ch === quote) quote = null; continue; }
    if (ch === "'" || ch === '"') { quote = ch; continue; }
    if (ch === '\\') { i += 1; continue; }
    if (SEPARATORS.has(ch)) {
      segments.push(command.slice(start, i));
      if ((ch === '&' || ch === '|') && command[i + 1] === ch) i += 1;
      start = i + 1;
    }
  }
  segments.push(command.slice(start));
  return segments.map((s) => s.trim()).filter((s) => s.length > 0);
};

interface Expansion { value: string; traceable: boolean }

const expandTilde = (raw: string, home: string): string => {
  if (raw === '~') return home;
  if (raw.startsWith('~/')) return home + raw.slice(1);
  return raw;
};

/** Expands ~ and simple $VAR/${VAR}; unresolvable substitutions are untraceable. */
const expandTarget = (raw: string, variables: Map<string, string>, home: string): Expansion => {
  if (raw.includes('$(') || raw.includes('`') || raw.includes('<(') || raw.includes('>(')) {
    return { value: raw, traceable: false };
  }
  if (raw.startsWith('~') && raw !== '~' && !raw.startsWith('~/')) return { value: raw, traceable: false };
  let value = expandTilde(raw, home);
  value = value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_m, name: string) =>
    variables.has(name) ? (variables.get(name) as string) : SENTINEL + name + SENTINEL);
  value = value.replace(/\$([A-Za-z_][A-Za-z0-9_]*)/g, (_m, name: string) =>
    variables.has(name) ? (variables.get(name) as string) : SENTINEL + name + SENTINEL);
  if (value.includes(SENTINEL)) return { value, traceable: false };
  return { value, traceable: true };
};

/** Longest non-glob directory prefix, e.g. /usr/local/foo* -> /usr/local. */
const globBase = (target: string): string => {
  const magic = target.search(/[*?[]/);
  if (magic === -1) return target;
  const literal = target.slice(0, magic);
  if (literal === '') return '.';
  if (literal.endsWith('/')) return literal.length === 1 ? '/' : literal.slice(0, -1);
  return dirname(literal);
};

const isSameOrAncestor = (ancestor: string, target: string): boolean =>
  target === ancestor || target.startsWith(ancestor.endsWith(sep) ? ancestor : ancestor + sep);

const criticalTarget = (resolved: string, cwd: string, home: string): boolean => {
  if (resolved === '/') return true;
  if (dirname(resolved) === '/') return true;
  if (resolved === home) return true;
  return isSameOrAncestor(resolved, cwd);
};

interface ScanContext {
  cwd: string;
  home: string;
  trackedCwd: string;
  variables: Map<string, string>;
  critical: string[];
  untraceable: boolean;
}

const createContext = (cwd: string, home: string): ScanContext => ({
  cwd, home, trackedCwd: cwd,
  variables: new Map([['HOME', home], ['PWD', cwd]]),
  critical: [], untraceable: false,
});

const applyCd = (tokens: string[], ctx: ScanContext): void => {
  const dirToken = tokens[1];
  if (dirToken === undefined || dirToken === '-') return;
  const expanded = expandTarget(dirToken, ctx.variables, ctx.home);
  if (expanded.traceable) ctx.trackedCwd = resolve(ctx.trackedCwd, expanded.value);
};

/** Returns the index of the rm/rmdir command word, or -1 for other commands. */
const findRmCommandIndex = (tokens: string[]): number => {
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token === undefined) continue;
    if (ASSIGNMENT_RE.test(token)) continue;
    const base = basename(token);
    if (COMMAND_WORDS.has(base)) {
      if (VALUE_OPTIONS.has(tokens[i + 1] ?? '')) i += 1;
      continue;
    }
    if (token.startsWith('-')) {
      if (VALUE_OPTIONS.has(token)) i += 1;
      continue;
    }
    return base === 'rm' || base === 'rmdir' ? i : -1;
  }
  return -1;
};

const classifyTarget = (rawTarget: string, ctx: ScanContext): void => {
  const expanded = expandTarget(rawTarget, ctx.variables, ctx.home);
  if (!expanded.traceable) { ctx.untraceable = true; return; }
  const base = globBase(expanded.value);
  const absolute = isAbsolute(base) ? resolve(base) : resolve(ctx.trackedCwd, base);
  if (criticalTarget(absolute, ctx.cwd, ctx.home)) ctx.critical.push(rawTarget);
};

const inspectRm = (tokens: string[], commandIndex: number, ctx: ScanContext): void => {
  let optionsEnded = false;
  for (let i = commandIndex + 1; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token === undefined) continue;
    if (!optionsEnded && token === '--') { optionsEnded = true; continue; }
    if (!optionsEnded && token.startsWith('-') && token !== '-') continue;
    classifyTarget(token, ctx);
  }
};

const inspectSegment = (segment: string, ctx: ScanContext): void => {
  const tokens = tokenize(segment);
  if (tokens.length === 0) return;
  for (const token of tokens) {
    const match = ASSIGNMENT_RE.exec(token);
    if (match?.[1] !== undefined && match[2] !== undefined) ctx.variables.set(match[1], match[2]);
  }
  const first = tokens[0];
  if (first !== undefined && basename(first) === 'cd') { applyCd(tokens, ctx); return; }
  const commandIndex = findRmCommandIndex(tokens);
  if (commandIndex >= 0) inspectRm(tokens, commandIndex, ctx);
};

export const criticalGuardForCommand = (command: string, options: CommandGuardOptions): ApprovalGuard | null => {
  const cwd = resolve(options.cwd);
  const home = resolve(options.home ?? homedir());
  const ctx = createContext(cwd, home);
  for (const segment of splitSegments(command)) inspectSegment(segment, ctx);
  if (ctx.critical.length > 0) {
    return {
      kind: 'critical-removal',
      reason: 'rm/rmdir targets a critical path (root, system directory, home, or the working directory tree)',
      targets: [...new Set(ctx.critical)].slice(0, 10),
    };
  }
  if (ctx.untraceable) {
    return {
      kind: 'untraceable-command',
      reason: 'an rm/rmdir target contains an unresolvable expansion; inspect the command before running it',
    };
  }
  return null;
};
