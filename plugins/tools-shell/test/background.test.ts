import { existsSync } from 'node:fs';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { asCallId, asSessionId, asTurnId, type ExecContext, type JsonValue, type ToolResult, type Workspace } from '@unagent/contracts';
import { localWorkspaceProvider } from '@unagent/plugin-workspace-local';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createShellTools } from '../src/index.ts';

const sandboxed = process.platform === 'darwin' && existsSync('/usr/bin/sandbox-exec');
const [shell, shellOutput, shellKill] = createShellTools({ defaultTimeoutMs: 5_000, maxTimeoutMs: 10_000 });
let workspace: Workspace;

beforeEach(async () => {
  workspace = await localWorkspaceProvider.open(await mkdtemp(join(tmpdir(), 'unagent-bg-')));
});
afterEach(() => workspace.shell.killAll?.());

const ctx = (): ExecContext => ({
  sessionId: asSessionId('s'), turnId: asTurnId('t'), callId: asCallId('c'), cwd: workspace.root, signal: new AbortController().signal,
  fs: workspace.fs, shell: { exec: (c, o) => workspace.shell.exec(c, o), spawn: (c) => workspace.shell.spawn!(c, {}), background: () => workspace.shell.background!() },
});
const run = (tool: typeof shell, input: Record<string, JsonValue>): Promise<ToolResult> => tool!.execute(input, ctx());
const out = (result: ToolResult): Record<string, unknown> => (result.status === 'ok' ? result.output as Record<string, unknown> : { error: result.message });

describe.skipIf(!sandboxed)('background shell commands', () => {
  it('starts a command, reads new output each time, and reports its exit', async () => {
    // `two` waits on a file the test creates, so the first read sees `one` alone however slowly the sandbox starts.
    const gate = join(workspace.root, 'gate');
    const started = out(await run(shell, { command: `echo one; while [ ! -f ${gate} ]; do sleep 0.05; done; echo two`, background: true }));
    expect(started).toMatchObject({ id: 'bg1', running: true });
    let first = '';
    for (let tries = 0; tries < 40 && first === ''; tries += 1) first = String(out(await run(shellOutput, { id: 'bg1', waitMs: 100 })).output);
    expect(first).toBe('one\n');
    await writeFile(gate, '');
    const second = out(await run(shellOutput, { id: 'bg1', waitMs: 5_000 }));
    expect(second).toMatchObject({ running: false, exitCode: 0, output: 'two\n' });
  });

  it('kills a running command and its children', async () => {
    out(await run(shell, { command: 'sleep 30 & sleep 30; echo never', background: true }));
    expect(out(await run(shellKill, { id: 'bg1' }))).toMatchObject({ killed: true });
    expect(out(await run(shellOutput, { id: 'bg1', waitMs: 2_000 }))).toMatchObject({ running: false, output: '' });
  });

  it('lists jobs without an id and rejects unknown ones', async () => {
    out(await run(shell, { command: 'sleep 5', background: true }));
    expect(out(await run(shellOutput, {}))).toMatchObject({ jobs: [{ id: 'bg1', command: 'sleep 5', running: true }] });
    expect(out(await run(shellOutput, { id: 'bg9' }))).toMatchObject({ error: expect.stringContaining('no background command') });
  });

  it('stops every job when the session closes (killAll)', async () => {
    out(await run(shell, { command: 'sleep 30', background: true }));
    const [job] = workspace.shell.background!();
    workspace.shell.killAll?.();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(job?.running).toBe(false);
  });
});
