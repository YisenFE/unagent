import { expandBraces, globToRegExp } from './glob.ts';

export interface IgnoredPathSets {
  readonly files: ReadonlySet<string>;
  readonly directories: ReadonlySet<string>;
}

export interface ExplicitIgnoreSets {
  readonly files: Set<string>;
  readonly directories: Set<string>;
}

interface CompiledPattern {
  readonly source: string;
  readonly hasLiteralSegment: boolean;
  readonly regex: RegExp;
}

/** A fully literal segment gives the pattern a concrete path anchor. */
const hasLiteralSegment = (pattern: string): boolean =>
  pattern.split('/').some((segment) => segment.length > 0 && !/[*?[]/.test(segment));

const compilePattern = (pattern: string): CompiledPattern[] =>
  expandBraces(pattern).map((source) => ({
    source,
    hasLiteralSegment: hasLiteralSegment(source),
    regex: globToRegExp(source),
  }));

const segmentMatches = (segment: string, value: string): boolean => globToRegExp(segment).test(value);

/**
 * Whether `directory` can be a prefix of a path matched by `pattern`.
 *
 * Fixed segments of the directory must match the corresponding pattern
 * segments. Once all fixed segments are consumed, the remaining pattern can
 * always be completed by a child entry. This lets walkGlob descend into an
 * ignored directory only when the requested pattern could match inside it.
 */
const canMatchDirectoryPrefix = (pattern: string, directory: string): boolean => {
  const patternSegments = pattern.split('/').filter((segment) => segment !== '');
  const pathSegments = directory.split('/').filter((segment) => segment !== '');
  const memo = new Map<string, boolean>();

  const visit = (patternIndex: number, pathIndex: number): boolean => {
    const key = `${patternIndex}:${pathIndex}`;
    const cached = memo.get(key);
    if (cached !== undefined) return cached;

    let result: boolean;
    if (pathIndex === pathSegments.length) {
      result = true;
    } else if (patternIndex === patternSegments.length) {
      result = false;
    } else {
      const segment = patternSegments[patternIndex] ?? '';
      if (segment === '**') {
        result = false;
        for (let nextPathIndex = pathIndex; nextPathIndex <= pathSegments.length; nextPathIndex += 1) {
          if (visit(patternIndex + 1, nextPathIndex)) {
            result = true;
            break;
          }
        }
      } else {
        const pathSegment = pathSegments[pathIndex] ?? '';
        result = segmentMatches(segment, pathSegment) && visit(patternIndex + 1, pathIndex + 1);
      }
    }

    memo.set(key, result);
    return result;
  };

  return visit(0, 0);
};

/** Exact pattern hit on an ignored file. Broad wildcard-only patterns stay ignored. */
export const patternExplicitlyMatchesPath = (pattern: string, path: string): boolean =>
  compilePattern(pattern).some((compiled) => compiled.hasLiteralSegment && compiled.regex.test(path));

/** Whether an ignored directory is named by the pattern or can contain a hit. */
export const patternMayMatchDirectory = (pattern: string, directory: string): boolean =>
  compilePattern(pattern).some(
    (compiled) => compiled.hasLiteralSegment && canMatchDirectoryPrefix(compiled.source, directory),
  );

/** Select the ignored entries that the caller's pattern explicitly asks for. */
export const explicitIgnoredPaths = (pattern: string, ignored: IgnoredPathSets): ExplicitIgnoreSets => {
  const compiledPatterns = compilePattern(pattern);
  const files = new Set<string>();
  const directories = new Set<string>();

  for (const path of ignored.files) {
    if (compiledPatterns.some((compiled) => compiled.hasLiteralSegment && compiled.regex.test(path))) {
      files.add(path);
    }
  }

  for (const directory of ignored.directories) {
    if (
      compiledPatterns.some(
        (compiled) => compiled.hasLiteralSegment && canMatchDirectoryPrefix(compiled.source, directory),
      )
    ) {
      directories.add(directory);
    }
  }

  return { files, directories };
};
