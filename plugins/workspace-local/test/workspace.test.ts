import { mkdir, mkdtemp, readFile, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isHarnessError, type Workspace } from '@unagent/contracts';
import { beforeEach, describe, expect, it } from 'vitest';
import { localWorkspaceProvider } from '../src/index.ts';

let workspace: Workspace;
let outside: string;

beforeEach(async () => {
  const base = await mkdtemp(join(tmpdir(), 'unagent-ws-'));
  outside = join(base, 'outside');
  await mkdir(join(base, 'root', 'src'), { recursive: true });
  await mkdir(outside);
  await writeFile(join(outside, 'secret.txt'), 'secret');
  await writeFile(join(base, 'root', 'src', 'a.ts'), 'export const a = 1;\n');
  await symlink(join(outside, 'secret.txt'), join(base, 'root', 'link-file'));
  await symlink(outside, join(base, 'root', 'link-dir'));
  workspace = await localWorkspaceProvider.open(join(base, 'root'));
});

const escapes = async (promise: Promise<unknown>): Promise<boolean> =>
  promise.then(() => false, (error: unknown) => isHarnessError(error, 'workspace_escape'));

describe('local workspace boundary', () => {
  it('reads and writes inside the workspace', async () => {
    await workspace.fs.writeText('src/new/b.ts', 'b');
    expect(await workspace.fs.readText('src/new/b.ts')).toBe('b');
    expect(await workspace.fs.glob('src/**/*.ts')).toEqual(['src/a.ts', 'src/new/b.ts']);
  });

  it.each([
    ['parent traversal', '../outside/secret.txt'],
    ['absolute path', '/etc/hosts'],
    ['symlinked file', 'link-file'],
    ['new file under a symlinked directory', 'link-dir/new.txt'],
  ])('rejects %s', async (_name, path) => {
    expect(await escapes(workspace.fs.writeText(path, 'x'))).toBe(true);
    expect(await escapes(workspace.fs.readText(path))).toBe(true);
  });

  it('lists one level, marks symlinks without following them, and refuses outside directories', async () => {
    expect(await workspace.fs.list?.('.')).toEqual(expect.arrayContaining([
      { name: 'src', type: 'dir' }, { name: 'link-file', type: 'symlink' }, { name: 'link-dir', type: 'symlink' },
    ]));
    expect(await workspace.fs.list?.('src')).toEqual([{ name: 'a.ts', type: 'file', size: 20 }]);
    expect(await escapes(workspace.fs.list?.('link-dir') ?? Promise.resolve())).toBe(true);
    expect(await escapes(workspace.fs.list?.('..') ?? Promise.resolve())).toBe(true);
  });

  it('leaves outside files untouched and rejects escaping glob patterns', async () => {
    await workspace.fs.writeText('link-file', 'pwned').catch(() => undefined);
    expect(await readFile(join(outside, 'secret.txt'), 'utf8')).toBe('secret');
    expect(await escapes(workspace.fs.glob('../**/*'))).toBe(true);
    expect(await workspace.fs.glob('**/*.txt')).toEqual([]);
  });

  it('runs shell commands in the root and kills them on timeout', async () => {
    const pwd = await workspace.shell.exec('pwd', { timeoutMs: 5_000, signal: new AbortController().signal });
    expect(pwd).toMatchObject({ exitCode: 0, stdout: `${workspace.root}\n`, timedOut: false });
    const slow = await workspace.shell.exec('sleep 5', { timeoutMs: 100, signal: new AbortController().signal });
    expect(slow.timedOut).toBe(true);
  });
});
