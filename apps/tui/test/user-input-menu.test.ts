import { PassThrough } from 'node:stream';
import { FakeModel, callTool, say } from '@unagent/testkit';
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

const until = async (check: () => boolean, describeScreen: () => string): Promise<void> => {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > 5_000) throw new Error(`timed out; screen:\n${describeScreen()}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

const start = async (model: FakeModel) => {
  daemon = await startTestDaemon({ model });
  const input = new PassThrough();
  const output = new PassThrough();
  const vt = new VirtualTerminal(100);
  output.on('data', (chunk: Buffer) => vt.write(chunk.toString('utf8')));
  app = new TuiApp({ socketPath: daemon.server.socketPath, cwd: '/tmp', input, output, interactive: true, color: false, columns: () => 100 });
  await app.start();
  const screen = (): string => vt.screen().join('\n');
  input.write('go\r');
  await until(() => screen().includes('Choose implementation'), screen);
  await until(() => screen().includes('❯ 1. Plan A'), screen);
  return { input, screen };
};

const modelWithQuestion = (finalText: string) => new FakeModel([
  callTool('ask_human', {
    question: 'Choose implementation',
    options: [
      { label: 'Plan A', description: 'Small native slice' },
      { label: 'Plan B', description: 'Full vertical slice' },
    ],
  }, 'ask-1'),
  say(finalText),
]);

const OPTION_DONE = 'OptionFlowReady';
const CUSTOM_DONE = 'CustomFlowReady';
const CANCEL_DONE = 'CancelFlowReady';

describe('ask_human interactive list', () => {
  it('moves with arrow keys and submits the highlighted option', async () => {
    const { input, screen } = await start(modelWithQuestion(OPTION_DONE));

    input.write('\u001b[B');
    await until(() => screen().includes('❯ 2. Plan B'), screen);
    expect(screen()).toContain('Full vertical slice');
    input.write('\r');

    await until(() => screen().includes(OPTION_DONE), screen);
    expect(screen()).toContain('"answer":"Plan B"');
    expect(screen()).not.toContain('↑/↓ choose');
  });

  it('accepts typed supplementary text as a custom answer', async () => {
    const { input, screen } = await start(modelWithQuestion(CUSTOM_DONE));

    input.write('Use a hybrid and keep it small\r');
    await until(() => screen().includes(CUSTOM_DONE), screen);
    expect(screen()).toContain('Use a hybrid and keep it small');
    expect(screen()).toContain('"custom":true');
  });

  it('cancels with Esc and lets the model continue', async () => {
    const { input, screen } = await start(modelWithQuestion(CANCEL_DONE));

    input.write('\u001b');
    await until(() => screen().includes(CANCEL_DONE), screen);
    expect(screen()).toContain('ask_human was cancelled');
  });

  it('accepts a numbered choice in plain line mode', async () => {
    daemon = await startTestDaemon({ model: modelWithQuestion('PlainChoiceReady') });
    const input = new PassThrough();
    const output = new PassThrough();
    let text = '';
    output.on('data', (chunk: Buffer) => { text += chunk.toString('utf8'); });
    app = new TuiApp({
      socketPath: daemon.server.socketPath, cwd: '/tmp', input, output, interactive: false, color: false,
    });
    await app.start();

    input.write('go\n');
    await until(() => text.includes('Answer with a number'), () => text);
    input.write('2\n');
    await until(() => text.includes('PlainChoiceReady'), () => text);
    expect(text).toContain('"answer":"Plan B"');
  });
});
