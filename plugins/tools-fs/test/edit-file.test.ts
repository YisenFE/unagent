import { asCallId, asSessionId, asTurnId, type ExecContext, type JsonValue } from '@unagent/contracts';
import { describe, expect, it } from 'vitest';
import { editFileTool } from '../src/index.ts';

const workspace = (files: Record<string, string>): ExecContext => ({
  sessionId: asSessionId('s'), turnId: asTurnId('t'), callId: asCallId('c'), cwd: '/w', signal: new AbortController().signal,
  fs: {
    resolve: async (path) => path,
    readText: async (path) => {
      const text = files[path];
      if (text === undefined) throw new Error(`ENOENT: ${path}`);
      return text;
    },
    writeText: async (path, text) => {
      files[path] = text;
    },
    glob: async () => Object.keys(files),
  },
  shell: { exec: async () => ({ exitCode: 0, stdout: '', stderr: '', timedOut: false }) },
});

const edit = (files: Record<string, string>, input: Record<string, JsonValue>) => editFileTool.execute({ path: 'a.ts', ...input }, workspace(files));

describe('edit_file', () => {
  it('replaces one unique occurrence and keeps $ sequences literal', async () => {
    const files = { 'a.ts': 'const a = 1;\nconst b = 2;\n' };
    expect(await edit(files, { old_text: 'b = 2', new_text: 'b = "$&"' })).toEqual({ status: 'ok', output: 'replaced 1 occurrence in a.ts' });
    expect(files['a.ts']).toBe('const a = 1;\nconst b = "$&";\n');
  });

  it('refuses ambiguous, missing and no-op edits without writing', async () => {
    const files = { 'a.ts': 'x\nx\n' };
    expect(await edit(files, { old_text: 'x', new_text: 'y' })).toMatchObject({ status: 'error', message: expect.stringContaining('appears 2 times') });
    expect(await edit(files, { old_text: 'z', new_text: 'y' })).toMatchObject({ status: 'error', message: expect.stringContaining('not found') });
    expect(await edit(files, { old_text: 'x', new_text: 'x' })).toMatchObject({ status: 'error', message: expect.stringContaining('the same') });
    expect(files['a.ts']).toBe('x\nx\n');
  });

  it('replaces every occurrence with replace_all', async () => {
    const files = { 'a.ts': 'x\nx\n' };
    expect(await edit(files, { old_text: 'x', new_text: 'y', replace_all: true })).toEqual({ status: 'ok', output: 'replaced 2 occurrences in a.ts' });
    expect(files['a.ts']).toBe('y\ny\n');
  });

  it('reports a missing file', async () => {
    expect(await editFileTool.execute({ path: 'none.ts', old_text: 'a', new_text: 'b' }, workspace({}))).toMatchObject({ status: 'error', message: expect.stringContaining('ENOENT') });
  });
});
