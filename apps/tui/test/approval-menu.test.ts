import { PassThrough } from 'node:stream';
import { FakeModel, callTool, echoTool, say } from '@unagent/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { startTestDaemon, type TestDaemon } from '../../../test/support/daemon.ts';
import { TuiApp } from '../src/index.ts';
import { VirtualTerminal } from './vt.ts';

let daemon: TestDaemon | undefined;
let app: TuiApp | undefined;
afterEach(async () => {
  app?.close();
  await daemon?.stop();
  app = undefined;
  daemon = undefined;
});

const until = async (check: () => boolean, describe: () => string): Promise<void> => {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > 5_000) throw new Error(`timed out; screen:\n${describe()}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

describe('interactive approval menu', () => {
  it('moves the selection with arrow keys and confirms with Enter', async () => {
    const writeTool = { ...echoTool, name: 'write', annotations: { destructive: true } };
    daemon = await startTestDaemon({ model: new FakeModel([callTool('write', { text: 'a' }, 'c1'), say('REPLY-ONE'), callTool('write', { text: 'b' }, 'c2'), say('REPLY-TWO')]), tools: [writeTool] });
    const input = new PassThrough();
    const output = new PassThrough();
    const vt = new VirtualTerminal(80);
    output.on('data', (chunk: Buffer) => vt.write(chunk.toString('utf8')));
    app = new TuiApp({ socketPath: daemon.server.socketPath, cwd: '/tmp', input, output, interactive: true, color: false, columns: () => 80 });
    await app.start();
    const screen = (): string => vt.screen().join('\n');

    input.write('go\r');
    await until(() => screen().includes('❯ 1. Yes, allow once'), screen);
    input.write('\u001b[B');
    await until(() => screen().includes('❯ 2. Yes, allow this tool'), screen);
    input.write('\r');
    await until(() => screen().includes('REPLY-ONE'), screen);
    expect(screen()).toContain('allowed for this session');
    expect(screen()).not.toContain('Yes, allow once');

    // The session-scoped allow means the second call does not ask again.
    input.write('again\r');
    await until(() => screen().includes('REPLY-TWO'), screen);
    expect(screen().match(/allowed for this session/g)).toHaveLength(1);
  });

  it('never shows a prompt for calls the policy allows', async () => {
    daemon = await startTestDaemon({ model: new FakeModel([callTool('echo', { text: 'a' }, 'c1'), say('REPLY-DONE')]), tools: [echoTool] });
    const input = new PassThrough();
    const output = new PassThrough();
    let text = '';
    output.on('data', (chunk: Buffer) => (text += chunk.toString('utf8')));
    app = new TuiApp({ socketPath: daemon.server.socketPath, cwd: '/tmp', input, output, interactive: false, color: false });
    await app.start();
    input.write('go\n');
    await until(() => text.includes('REPLY-DONE'), () => text);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(text).toContain('⎿ allowed by approval-client:read-only');
    expect(text).not.toContain('? Allow');
  });

  it('denies with Esc', async () => {
    const writeTool = { ...echoTool, name: 'write', annotations: { destructive: true } };
    daemon = await startTestDaemon({ model: new FakeModel([callTool('write', { text: 'a' }, 'c1'), say('REPLY-DENIED')]), tools: [writeTool] });
    const input = new PassThrough();
    const output = new PassThrough();
    const vt = new VirtualTerminal(80);
    output.on('data', (chunk: Buffer) => vt.write(chunk.toString('utf8')));
    app = new TuiApp({ socketPath: daemon.server.socketPath, cwd: '/tmp', input, output, interactive: true, color: false, columns: () => 80 });
    await app.start();
    const screen = (): string => vt.screen().join('\n');
    input.write('go\r');
    await until(() => screen().includes('❯ 1. Yes, allow once'), screen);
    input.write('\u001b');
    await until(() => screen().includes('REPLY-DENIED'), screen);
    expect(screen()).toContain('denied by local-1');
  });
});
