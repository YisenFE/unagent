import { asCallId, asSessionId, asTurnId, type DirEntry, type ExecContext } from '@unagent/contracts';
import { describe, expect, it } from 'vitest';
import { listDirTool } from '../src/index.ts';

const ctx = (entries: DirEntry[] | null): ExecContext => ({
  sessionId: asSessionId('s'), turnId: asTurnId('t'), callId: asCallId('c'), cwd: '/w', signal: new AbortController().signal,
  fs: {
    resolve: async (p) => p, readText: async () => '', writeText: async () => undefined, glob: async () => [],
    ...(entries === null ? {} : { list: async () => entries }),
  },
  shell: { exec: async () => ({ exitCode: 0, stdout: '', stderr: '', timedOut: false }) },
});

describe('list_dir', () => {
  it('lists directories first, then symlinks, then files with sizes', async () => {
    const result = await listDirTool.execute({}, ctx([
      { name: 'b.ts', type: 'file', size: 12 }, { name: 'src', type: 'dir' }, { name: 'link', type: 'symlink' }, { name: 'a.ts', type: 'file', size: 3 },
    ]));
    expect(result).toEqual({ status: 'ok', output: 'src/\nlink@\na.ts  3\nb.ts  12' });
  });

  it('says when a directory is empty or the workspace cannot list', async () => {
    expect(await listDirTool.execute({ path: 'docs' }, ctx([]))).toEqual({ status: 'ok', output: 'docs is empty' });
    expect(await listDirTool.execute({}, ctx(null))).toMatchObject({ status: 'error', message: expect.stringContaining('use glob') });
  });
});
