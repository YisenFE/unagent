import { expandBraces, globToRegExp } from './glob.ts';

export interface IgnoredPathSets {
  readonly files: ReadonlySet<string>;
  readonly directories: ReadonlySet<string>;
}

export interface ExplicitIgnoreSets {
  readonly files: Set<string>;
  readonly directories: Set<string>;
}

const segmentsOf = (path: string): string[] => path.split('/').filter((segment) => segment !== '' && segment !== '.');

const isLiteral = (segment: string): boolean => !/[*?[]/.test(segment);

/**
 * Whether the pattern spells out the last segment of `path`, with the segments
 * before it matching. `packages/web/dist/x.js` names `packages/web/dist`; a
 * wildcard below `packages` only happens to cover it.
 */
const names = (pattern: readonly string[], path: readonly string[]): boolean => {
  const [segment, ...restPattern] = pattern;
  const [name, ...restPath] = path;
  if (segment === undefined || name === undefined) return false;
  if (segment === '**') return names(restPattern, path) || names(pattern, restPath);
  if (!globToRegExp(segment).test(name)) return false;
  return restPath.length === 0 ? isLiteral(segment) : names(restPattern, restPath);
};

/**
 * Select the ignored entries that the caller's pattern explicitly asks for: a
 * directory it names, and a file it matches when it names the file or the
 * folder the file is in. Merely covering an entry with a wildcard is not asking
 * for it, or a search below `packages` would bring back every build folder.
 *
 * Folders above a selected entry are included: git also lists a folder whose
 * whole content is ignored, and the walk has to get through it.
 */
export const explicitIgnoredPaths = (pattern: string, ignored: IgnoredPathSets): ExplicitIgnoreSets => {
  const alternatives = expandBraces(pattern).map((source) => ({ segments: segmentsOf(source), regex: globToRegExp(source) }));
  const files = [...ignored.files].filter((file) => {
    const path = segmentsOf(file);
    return alternatives.some(({ segments, regex }) =>
      regex.test(file) && (names(segments, path) || names(segments, path.slice(0, -1))));
  });
  const named = [...ignored.directories].filter((directory) =>
    alternatives.some(({ segments }) => names(segments, segmentsOf(directory))));
  const directories = new Set(named);
  for (const path of [...named, ...files]) {
    for (let end = path.lastIndexOf('/'); end > 0; end = path.lastIndexOf('/', end - 1)) directories.add(path.slice(0, end));
  }
  return { files: new Set(files), directories };
};
