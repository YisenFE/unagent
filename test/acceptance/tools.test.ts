import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Kernel } from '@unagent/kernel';
import { FakeModel, allowAll, callTool, eventsOfType, say } from '@unagent/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { createProject, createRealKernel } from './harness.ts';

let kernel: Kernel | undefined;
afterEach(async () => {
  await kernel?.dispose();
  kernel = undefined;
});

describe('acceptance: real tools', () => {
  it('reads a file, fixes a typo and runs the test (script 1)', async () => {
    const cwd = await createProject();
    const model = new FakeModel([
      callTool('read_file', { path: 'greet.js' }, 'c1'),
      callTool('write_file', { path: 'greet.js', content: "export const greet = (name) => `Hello, ${name}!`;\n" }, 'c2'),
      callTool('shell', { command: 'node greet.test.js' }, 'c3'),
      say('Fixed the typo; the test passes.'),
    ]);
    ({ kernel } = await createRealKernel(model, allowAll));
    const session = await kernel.sessions.create({ cwd });
    await session.submit('fix the failing test', 'test');
    await session.whenIdle();
    const results = eventsOfType(session.log.events, 'tool/result').map((event) => event.result);
    expect(results[0]).toEqual({ status: 'ok', output: "export const greet = (name) => `Helo, ${name}!`;\n" });
    expect(results[2]).toMatchObject({ status: 'ok', output: { exitCode: 0, stdout: 'ok\n' } });
    expect(await readFile(join(cwd, 'greet.js'), 'utf8')).toContain('Hello');
    expect(eventsOfType(session.log.events, 'turn/completed')[0]?.outcome).toEqual({ status: 'completed' });
    expect(model.requests[0]?.system).toContain('coding agent');
  });

  it('returns a typed error when shell is denied and the model switches approach (script 5)', async () => {
    const cwd = await createProject();
    const model = new FakeModel([
      callTool('shell', { command: 'cat greet.js' }, 'c1'),
      (request) => {
        expect(request.messages.at(-1)).toMatchObject({ role: 'tool', content: expect.stringMatching(/^\[error:denied\]/) });
        return callTool('read_file', { path: 'greet.js' }, 'c2');
      },
      say('Read it without the shell.'),
    ]);
    const approver = async (request: { toolName: string }) =>
      ({ decision: request.toolName === 'shell' ? 'deny' : 'allow', scope: 'once', by: 'user' }) as const;
    ({ kernel } = await createRealKernel(model, approver));
    const session = await kernel.sessions.create({ cwd });
    await session.submit('show greet.js', 'test');
    await session.whenIdle();
    const results = eventsOfType(session.log.events, 'tool/result').map((event) => event.result);
    expect(results[0]).toMatchObject({ status: 'error', code: 'denied' });
    expect(results[1]).toMatchObject({ status: 'ok' });
    expect(eventsOfType(session.log.events, 'tool/started').map((event) => event.callId)).toEqual(['c2']);
  });

  it('rejects invalid arguments and workspace escapes as tool errors', async () => {
    const cwd = await createProject();
    const model = new FakeModel([
      callTool('read_file', { path: 42 }, 'c1'),
      callTool('write_file', { path: '../evil.txt', content: 'x' }, 'c2'),
      say('done'),
    ]);
    ({ kernel } = await createRealKernel(model, allowAll));
    const session = await kernel.sessions.create({ cwd });
    await session.submit('try things', 'test');
    await session.whenIdle();
    const results = eventsOfType(session.log.events, 'tool/result').map((event) => event.result);
    expect(results[0]).toMatchObject({ code: 'invalid_input', message: expect.stringContaining('input/path must be string') });
    expect(results[1]).toMatchObject({ code: 'failed', message: expect.stringContaining('outside the workspace') });
  });

  it('includes AGENTS.md in the system prompt', async () => {
    const cwd = await createProject();
    await import('node:fs/promises').then((fs) => fs.writeFile(join(cwd, 'AGENTS.md'), 'Always run tests.'));
    const model = new FakeModel([say('ok')]);
    ({ kernel } = await createRealKernel(model, allowAll));
    const session = await kernel.sessions.create({ cwd });
    await session.submit('hi', 'test');
    await session.whenIdle();
    expect(model.requests[0]?.system).toContain('Always run tests.');
  });
});
