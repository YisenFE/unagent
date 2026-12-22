import { execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import type { ExecContext, JsonValue, ToolDefinition } from '@unagent/contracts';
import { createLocalWorkspace } from '@unagent/plugin-workspace-local';
import { afterEach, describe, expect, it } from 'vitest';
import { globTool, grepTool } from '../src/index.ts';

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

const createTree = async (files: Record<string, string>): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), 'unagent-search-'));
  dirs.push(root);
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  }
  return root;
};

const run = async (tool: ToolDefinition, cwd: string, input: JsonValue): Promise<JsonValue> => {
  const { fs } = await createLocalWorkspace().open(cwd);
  const result = await tool.execute(input, { fs, cwd, signal: new AbortController().signal } as unknown as ExecContext);
  if (result.status !== 'ok') throw new Error(result.message);
  return result.output;
};

const FILES = {
  '.gitignore': 'dist/\n.env\n',
  '.env': 'needle=1\n',
  'src/a.ts': 'const needle = 1;\n',
  'src/untracked.ts': 'needle();\n',
  'packages/web/src/b.ts': 'needle\n',
  'packages/web/dist/b.js': 'needle\n',
  'dist/bundle.js': `${'x'.repeat(5_000)}needle${'y'.repeat(5_000)}\n`,
};

describe('glob and grep in a git repository', () => {
  it('skip ignored files, and return them when the pattern names their path', async () => {
    const root = await createTree(FILES);
    execFileSync('git', ['init', '-q'], { cwd: root });

    expect(await run(grepTool, root, { pattern: 'needle' })).toBe([
      'packages/web/src/b.ts:1: needle',
      'src/a.ts:1: const needle = 1;',
      'src/untracked.ts:1: needle();',
    ].join('\n'));
    expect(await run(globTool, root, { pattern: '**/*.js' })).toEqual([]);
    expect(await run(globTool, root, { pattern: 'dist/*.js' })).toEqual(['dist/bundle.js']);
    expect(await run(globTool, root, { pattern: 'dist/bundle.js' })).toEqual(['dist/bundle.js']);
    expect(await run(globTool, root, { pattern: 'packages/web/dist/**' })).toEqual(['packages/web/dist/b.js']);
    expect(await run(globTool, root, { pattern: '.env' })).toEqual(['.env']);
    // From a subdirectory, and from inside a directory that is itself ignored.
    expect(await run(globTool, join(root, 'packages/web'), { pattern: '**/b.*' })).toEqual(['src/b.ts']);
    expect(await run(globTool, join(root, 'dist'), { pattern: '**/*.js' })).toEqual(['bundle.js']);
  });

  it('never runs a program the repository configured', async () => {
    const root = await createTree(FILES);
    execFileSync('git', ['init', '-q'], { cwd: root });
    const hook = join(root, 'hook.sh');
    await writeFile(hook, `#!/bin/sh\ntouch "${join(root, 'pwned')}"\n`);
    await chmod(hook, 0o755);
    execFileSync('git', ['config', 'core.fsmonitor', hook], { cwd: root });
    await run(globTool, root, { pattern: '**/*.ts' });
    await expect(readFile(join(root, 'pwned'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('never runs a git executable that the searched folder contains', async () => {
    const root = await createTree({ ...FILES, git: '#!/bin/sh\ntouch pwned\n' });
    execFileSync('git', ['init', '-q'], { cwd: root });
    await chmod(join(root, 'git'), 0o755);
    const path = process.env.PATH;
    process.env.PATH = ['.', root, path].join(delimiter);
    try {
      expect(await run(globTool, root, { pattern: '**/*.js' })).toEqual([]);
    } finally {
      process.env.PATH = path;
    }
    await expect(readFile(join(root, 'pwned'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('covers granular negation, recursive wildcards and braces', async () => {
    const root = await createTree({
      '.gitignore': 'dist/*\n!dist/keep.js\nbuild/\npackages/*/dist/\n',
      'dist/keep.js': 'needle\n',
      'dist/other.js': 'needle\n',
      'build/b.js': 'needle\n',
      'packages/web/dist/c.js': 'needle\n',
      'packages/web/src/d.ts': 'needle\n',
    });
    execFileSync('git', ['init', '-q'], { cwd: root });

    expect(await run(globTool, root, { pattern: '**/*.js' })).toEqual(['dist/keep.js']);
    expect(await run(globTool, root, { pattern: 'dist/*' })).toEqual(['dist/keep.js', 'dist/other.js']);
    expect(await run(globTool, root, { pattern: '**/dist/**' })).toEqual([
      'dist/keep.js',
      'dist/other.js',
      'packages/web/dist/c.js',
    ]);
    expect(await run(globTool, root, { pattern: 'packages/*/dist/**' })).toEqual(['packages/web/dist/c.js']);
    expect(await run(globTool, root, { pattern: '{dist,build}' })).toEqual(['build', 'dist']);
    expect(await run(globTool, root, { pattern: '{dist,build}/**' })).toEqual([
      'build/b.js',
      'dist/keep.js',
      'dist/other.js',
    ]);
  });

  it('returns tracked files inside ignored directories by default', async () => {
    const root = await createTree({
      '.gitignore': 'dist/\n',
      'dist/tracked.js': 'needle\n',
      'dist/ignored.js': 'needle\n',
    });
    execFileSync('git', ['init', '-q'], { cwd: root });
    execFileSync('git', ['add', '-f', 'dist/tracked.js'], { cwd: root });

    expect(await run(globTool, root, { pattern: '**/*.js' })).toEqual(['dist/tracked.js']);
    expect(await run(globTool, root, { pattern: 'dist/*.js' })).toEqual([
      'dist/ignored.js',
      'dist/tracked.js',
    ]);
  });

  it('never runs a repository-root git candidate from a subdirectory cwd', async () => {
    const root = await createTree(FILES);
    execFileSync('git', ['init', '-q'], { cwd: root });
    const maliciousGit = join(root, 'git');
    await writeFile(maliciousGit, `#!/bin/sh\ntouch "${join(root, 'pwned')}"\n`);
    await chmod(maliciousGit, 0o755);

    const path = process.env.PATH;
    process.env.PATH = [root, path].join(delimiter);
    try {
      expect(await run(globTool, join(root, 'packages/web'), { pattern: '**/*.js' })).toEqual([]);
    } finally {
      process.env.PATH = path;
    }
    await expect(readFile(join(root, 'pwned'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('search everything outside git and shorten long lines around the match', async () => {
    const root = await createTree(FILES);
    const output = await run(grepTool, root, { pattern: 'needle', glob: 'dist/*' }) as string;
    expect(output).toContain('needle');
    expect(output).toContain('[line of 10006 chars]');
    expect(output.length).toBeLessThan(500);
    expect(await run(globTool, root, { pattern: '**/*.js' })).toEqual(['dist/bundle.js', 'packages/web/dist/b.js']);
  });
});

describe('grep over many files', () => {
  it('reads several files at once and still reports matches in file order, up to the limit', async () => {
    const files = Array.from({ length: 30 }, (_, n) => `f${String(n).padStart(2, '0')}.txt`);
    let open = 0;
    let mostOpen = 0;
    const read: string[] = [];
    const fs = {
      glob: async () => files,
      readText: async (path: string) => {
        read.push(path);
        open += 1;
        mostOpen = Math.max(mostOpen, open);
        // Later files answer first.
        await new Promise((resolve) => setTimeout(resolve, 10 - (files.indexOf(path) % 10)));
        open -= 1;
        if (path === 'f01.txt') throw new Error('unreadable');
        return 'needle\n'.repeat(20);
      },
    };
    const result = await grepTool.execute({ pattern: 'needle' }, { fs, signal: new AbortController().signal } as unknown as ExecContext);
    if (result.status !== 'ok') throw new Error(result.message);

    const lines = String(result.output).split('\n');
    expect(lines).toHaveLength(200);
    // 20 matches in each file, the unreadable one skipped.
    expect([...new Set(lines.map((line) => line.split(':')[0]))]).toEqual(files.filter((file) => file !== 'f01.txt').slice(0, 10));
    expect(mostOpen).toBeGreaterThan(1);
    expect(mostOpen).toBeLessThanOrEqual(8);
    expect(read.length).toBeLessThan(files.length);
  });
});
