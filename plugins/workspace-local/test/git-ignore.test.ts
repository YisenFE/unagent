import { execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { isInside } from '../src/boundary.ts';
import { findGit, findGitWorkTreeRoot, gitIgnoreFor } from '../src/git-ignore.ts';
import { walkGlob } from '../src/glob.ts';

const roots: string[] = [];
const originalPath = process.env.PATH;

afterEach(async () => {
  process.env.PATH = originalPath;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const makeRepo = async (files: Record<string, string>): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), 'unagent-git-ignore-'));
  roots.push(root);
  for (const [path, contents] of Object.entries(files)) {
    await mkdir(join(root, dirname(path)), { recursive: true });
    await writeFile(join(root, path), contents);
  }
  execFileSync('git', ['init', '-q'], { cwd: root });
  return root;
};

const walkWithGitIgnore = async (
  root: string,
  pattern: string,
  walkPattern = pattern,
): Promise<string[]> => {
  const gitIgnored = await gitIgnoreFor(root, pattern);
  return walkGlob(walkPattern, {
    cwd: root,
    ignore: (relativePath) =>
      relativePath.split('/').some((segment) => segment === '.git' || segment === 'node_modules') ||
      gitIgnored(relativePath),
  });
};

describe('git ignore exception patterns', () => {
  it('handles granular ignores and negation', async () => {
    const root = await makeRepo({
      '.gitignore': 'dist/*\n!dist/keep.js\n',
      'dist/keep.js': 'keep',
      'dist/other.js': 'other',
      'src/app.ts': 'export const value = 1;\n',
    });

    await expect(walkWithGitIgnore(root, '**/*.js')).resolves.toEqual(['dist/keep.js']);
    await expect(walkWithGitIgnore(root, 'dist/*')).resolves.toEqual(['dist/keep.js', 'dist/other.js']);
    await expect(walkWithGitIgnore(root, 'dist/other.js')).resolves.toEqual(['dist/other.js']);
  });

  it('supports recursive wildcard and brace patterns', async () => {
    const root = await makeRepo({
      '.gitignore': 'dist/\nbuild/\npackages/*/dist/\n',
      'dist/a.js': 'a',
      'build/b.js': 'b',
      'packages/web/dist/c.js': 'c',
      'packages/web/src/d.ts': 'd',
    });

    await expect(walkWithGitIgnore(root, '**/*.js')).resolves.toEqual([]);
    await expect(walkWithGitIgnore(root, '**/dist/**')).resolves.toEqual([
      'dist/a.js',
      'packages/web/dist/c.js',
    ]);
    await expect(walkWithGitIgnore(root, 'packages/*/dist/**')).resolves.toEqual([
      'packages/web/dist/c.js',
    ]);
    await expect(walkWithGitIgnore(root, '{dist,build}', '{dist,build}')).resolves.toEqual([
      'build',
      'dist',
    ]);
    await expect(walkWithGitIgnore(root, '{dist,build}/**', '{dist,build}/**')).resolves.toEqual([
      'build/b.js',
      'dist/a.js',
    ]);
  });

  it('keeps skipping ignored folders that a wildcard below a named folder merely covers', async () => {
    const root = await makeRepo({
      '.gitignore': 'dist/\n*.log\n',
      'packages/web/src/a.js': 'a',
      'packages/web/dist/b.js': 'b',
      'packages/web/debug.log': 'log',
    });

    for (const pattern of ['packages/**/*.js', 'packages/**', 'packages/web/**', '{packages,apps}/**/*', 'packages/*/*/*.js']) {
      const found = await walkWithGitIgnore(root, pattern);
      expect(found, pattern).toContain('packages/web/src/a.js');
      expect(found, pattern).not.toContain('packages/web/dist/b.js');
    }
    await expect(walkWithGitIgnore(root, 'packages/**/dist/*.js')).resolves.toEqual(['packages/web/dist/b.js']);
    await expect(walkWithGitIgnore(root, 'packages/web/*.log')).resolves.toEqual(['packages/web/debug.log']);
  });

  it('reaches a named folder below folders that hold nothing but ignored files', async () => {
    const root = await makeRepo({ '.gitignore': 'dist/\n', 'apps/web/dist/a.js': 'a', 'src/b.js': 'b' });

    await expect(walkWithGitIgnore(root, 'apps/**')).resolves.not.toContain('apps/web/dist/a.js');
    for (const pattern of ['**/dist/**', 'apps/*/dist/*.js', 'apps/web/dist/a.js']) {
      await expect(walkWithGitIgnore(root, pattern), pattern).resolves.toContain('apps/web/dist/a.js');
    }
  });

  it('keeps tracked files inside an ignored directory by default', async () => {
    const root = await makeRepo({
      '.gitignore': 'dist/\n',
      'dist/tracked.js': 'tracked',
      'dist/ignored.js': 'ignored',
    });
    execFileSync('git', ['add', '-f', 'dist/tracked.js'], { cwd: root });

    await expect(walkWithGitIgnore(root, '**/*.js')).resolves.toEqual(['dist/tracked.js']);
    await expect(walkWithGitIgnore(root, 'dist/*.js')).resolves.toEqual([
      'dist/ignored.js',
      'dist/tracked.js',
    ]);
  });

  it('fails open when no safe git executable is available', async () => {
    const root = await makeRepo({
      '.gitignore': 'dist/\n',
      'dist/a.js': 'a',
    });
    process.env.PATH = '';

    const ignored = await gitIgnoreFor(root, '**/*');
    expect(ignored('dist/a.js')).toBe(false);
  });
});

describe('safe git discovery', () => {
  it('walks up to a .git directory or .git worktree file', async () => {
    const root = await makeRepo({ 'package.json': '{}' });
    const subdirectory = join(root, 'packages', 'web');
    await mkdir(subdirectory, { recursive: true });

    await expect(findGitWorkTreeRoot(subdirectory)).resolves.toBe(await realpath(root));

    const linkedWorktree = await mkdtemp(join(tmpdir(), 'unagent-git-file-'));
    roots.push(linkedWorktree);
    await writeFile(join(linkedWorktree, '.git'), 'gitdir: /somewhere/else/.git/worktrees/example\n');
    await mkdir(join(linkedWorktree, 'sub'), { recursive: true });
    await expect(findGitWorkTreeRoot(join(linkedWorktree, 'sub'))).resolves.toBe(
      await realpath(linkedWorktree),
    );
  });

  it('excludes every git candidate inside the work-tree root, including a parent of cwd', async () => {
    const root = await makeRepo({ 'package.json': '{}' });
    const subdirectory = join(root, 'packages', 'web');
    await mkdir(subdirectory, { recursive: true });
    const maliciousGit = join(root, 'git');
    await writeFile(maliciousGit, '#!/bin/sh\nexit 0\n');
    await chmod(maliciousGit, 0o755);

    process.env.PATH = [root, originalPath].join(delimiter);
    const safeGit = await findGit(subdirectory);
    expect(safeGit).not.toBeNull();
    expect(isInside(await realpath(root), safeGit ?? '')).toBe(false);

    process.env.PATH = root;
    await expect(findGit(subdirectory)).resolves.toBeNull();
  });
});
