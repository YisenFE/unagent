import { PassThrough } from 'node:stream';
import { FakeModel, callTool, echoTool, say } from '@unagent/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { startTestDaemon, type TestDaemon } from '../../../test/support/daemon.ts';
import { TuiApp } from '../src/index.ts';

let daemon: TestDaemon | undefined;
let app: TuiApp | undefined;
afterEach(async () => {
  app?.close();
  await daemon?.stop();
  app = undefined;
  daemon = undefined;
});

const waitForOutput = (read: () => string, pattern: RegExp): Promise<void> =>
  new Promise((resolve, reject) => {
    const started = Date.now();
    const check = (): void => {
      if (pattern.test(read())) resolve();
      else if (Date.now() - started > 5_000) reject(new Error(`timed out waiting for ${pattern}; output:\n${read()}`));
      else setTimeout(check, 10);
    };
    check();
  });

const startApp = async (model: FakeModel) => {
  daemon = await startTestDaemon({ model, tools: [{ ...echoTool, name: 'write', annotations: { destructive: true } }] });
  const input = new PassThrough();
  const output = new PassThrough();
  let text = '';
  output.on('data', (chunk: Buffer) => (text += chunk.toString('utf8')));
  app = new TuiApp({ socketPath: daemon.server.socketPath, cwd: '/tmp', input, output, reconnectDelayMs: 20, interactive: false, color: false });
  await app.start();
  return { input, read: () => text };
};

describe('TUI', () => {
  it('streams the reply, asks for approval and shows the tool result', async () => {
    const { input, read } = await startApp(new FakeModel([callTool('write', { text: 'hi' }, 'c1', 'Writing. '), say('All done.', 3)]));
    input.write('please write\n');
    await waitForOutput(read, /\? Allow write \{"text":"hi"\}/);
    input.write('maybe\n');
    await waitForOutput(read, /Allow write[^\n]*\n[^]*Allow write/);
    input.write('y\n');
    await waitForOutput(read, /All done\.\n/);
    expect(read()).toContain('❯ please write');
    expect(read()).toContain('Writing. \n⏺ write {"text":"hi"}');
    expect(read()).toContain('⎿ allowed by local-1');
    expect(read()).toContain('⎿ ok {"text":"hi"}');
  });

  it('reconnects after the connection drops and continues the same session', async () => {
    const { input, read } = await startApp(new FakeModel([say('first'), say('second')]));
    input.write('one\n');
    await waitForOutput(read, /first\n/);
    const sessionId = app?.client.sessionId;
    app?.client['socket']?.destroy();
    await waitForOutput(read, /reconnecting/);
    await new Promise((resolve) => setTimeout(resolve, 100));
    input.write('two\n');
    await waitForOutput(read, /second\n/);
    expect(app?.client.sessionId).toBe(sessionId);
  });

  it('shows thinking text before the answer, on its own line', async () => {
    const thinking = { events: [{ type: 'reasoning.delta', text: 'pondering' }, { type: 'text.delta', text: 'Answer.' }, { type: 'finish', reason: 'stop' }] } as const;
    const { input, read } = await startApp(new FakeModel([{ events: [...thinking.events] }]));
    input.write('q\n');
    await waitForOutput(read, /Answer\.\n/);
    expect(read()).toContain('✻ pondering\nAnswer.\n');
  });
});
