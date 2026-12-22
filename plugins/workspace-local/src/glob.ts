import { readdir } from 'node:fs/promises';
import type { Dirent } from 'node:fs';
import { join } from 'node:path';

/**
 * Small dependency-free glob walker that replaces `glob` from
 * `node:fs/promises` (added in Node 22) so the packaged daemon keeps running
 * on the declared Node 20 runtime floor.
 *
 * Supports `*` (within one path segment), `**` (across segments), `?`,
 * `[...]` character classes and `{a,b}` brace expansion. Matching is against
 * `/`-separated relative paths. Symlink/out-of-root safety stays with the
 * caller, which re-checks every match through `realpath`.
 */

const REGEX_SPECIAL = /[.+^${}()|\\]/g;

const escapeRegExp = (value: string): string => value.replace(REGEX_SPECIAL, '\\$&');

/** Expand `{a,b}` groups into the cartesian product of alternatives. */
export const expandBraces = (pattern: string): string[] => {
  const match = /\{([^{}]*)\}/.exec(pattern);
  if (match === null) return [pattern];
  const alternatives = (match[1] ?? '').split(',');
  const prefix = pattern.slice(0, match.index);
  const suffix = pattern.slice(match.index + match[0].length);
  return alternatives.flatMap((alternative) => expandBraces(prefix + alternative + suffix));
};

export const globToRegExp = (pattern: string): RegExp => {
  let source = '^';
  for (let i = 0; i < pattern.length; i += 1) {
    const char = pattern[i] ?? '';
    if (char === '*') {
      if (pattern[i + 1] === '*') {
        i += 1;
        if (pattern[i + 1] === '/') {
          // `**/` matches zero or more leading directories.
          i += 1;
          source += '(?:.*/)?';
        } else {
          // Bare/trailing `**` matches anything, including separators.
          source += '.*';
        }
      } else {
        source += '[^/]*';
      }
    } else if (char === '?') {
      source += '[^/]';
    } else if (char === '[') {
      const end = pattern.indexOf(']', i + 1);
      if (end !== -1) {
        let classBody = pattern.slice(i + 1, end);
        if (classBody.startsWith('!')) classBody = `^${classBody.slice(1)}`;
        source += `[${classBody}]`;
        i = end;
      } else {
        source += '\\[';
      }
    } else {
      source += escapeRegExp(char);
    }
  }
  return new RegExp(`${source}$`);
};

export interface WalkGlobOptions {
  cwd: string;
  /** `/`-separated relative path; a truthy result skips the entry and its subtree. */
  ignore?: (relativePath: string) => boolean;
}

export async function walkGlob(pattern: string, options: WalkGlobOptions): Promise<string[]> {
  const { cwd, ignore } = options;
  const regexps = expandBraces(pattern).map(globToRegExp);
  const matches: string[] = [];

  const walk = async (dir: string, relDir: string): Promise<void> => {
    let entries: Dirent[];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const relPath = relDir === '' ? entry.name : `${relDir}/${entry.name}`;
      if (ignore?.(relPath)) continue;
      if (regexps.some((re) => re.test(relPath))) matches.push(relPath);
      if (entry.isDirectory()) await walk(join(dir, entry.name), relPath);
    }
  };

  await walk(cwd, '');
  return matches;
}
