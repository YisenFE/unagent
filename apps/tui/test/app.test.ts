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
  daemon = await startTestDaemon({
    model,
    tools: [echoTool, { ...echoTool, name: 'write', annotations: { destructive: true } }],
  });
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

  it('prefers visible answer text over streamed reasoning', async () => {
    const thinking = { events: [{ type: 'reasoning.delta', text: 'pondering' }, { type: 'text.delta', text: 'Answer.' }, { type: 'finish', reason: 'stop' }] } as const;
    const { input, read } = await startApp(new FakeModel([{ events: [...thinking.events] }]));
    input.write('q\n');
    await waitForOutput(read, /Answer\.\n/);
    const output = read();
    expect(output).toContain('Answer.\n');
    // Visible body text has priority; reasoning is only the fallback narration.
    expect(output).not.toContain('pondering');
  });

  it('renders reasoning as body narration before a tool-call-only message', async () => {
    const toolOnly = {
      events: [
        { type: 'reasoning.delta', text: '我先检查渲染链路。' },
        { type: 'tool.call', id: 'c1', name: 'echo', args: { text: 'hi' } },
        { type: 'finish', reason: 'tool_use' },
      ],
    } as const;
    const { input, read } = await startApp(new FakeModel([{ events: [...toolOnly.events] }, say('Done.')]));
    input.write('investigate\n');
    await waitForOutput(read, /Done\.\n/);
    const output = read();
    expect(output).toContain('我先检查渲染链路。');
    expect(output).toContain('⏺ echo {"text":"hi"}');
    expect(output.indexOf('我先检查渲染链路。')).toBeLessThan(output.indexOf('⏺ echo'));
  });

  it('renders streamed markdown with tables, lists and framed code', async () => {
    const markdown = [
      '# Results',
      '',
      '| name | score |',
      '| --- | --: |',
      '| ada | 99 |',
      '',
      '- first',
      '- second',
      '',
      '```ts',
      'const x = 1;',
      '```',
    ].join('\n');
    const { input, read } = await startApp(new FakeModel([say(markdown, 4)]));
    input.write('show me\n');
    await waitForOutput(read, /└/);
    const output = read();
    expect(output).toContain('Results');
    expect(output).toContain('┌');
    expect(output).toContain('ada');
    expect(output).toContain('• first');
    expect(output).toContain('• second');
    expect(output).toContain('const x = 1;');
    // The raw fence markers must not leak into the rendered output.
    expect(output).not.toContain('```ts');
  });

  it('shows each block exactly once while streaming several of them', async () => {
    const markdown = ['first paragraph here', '', 'second paragraph here', '', '- item one', '- item two'].join('\n');
    const { input, read } = await startApp(new FakeModel([say(markdown, 5)]));
    input.write('go\n');
    await waitForOutput(read, /item two/);
    const output = read();
    const count = (text: string): number => output.split(text).length - 1;
    expect(count('first paragraph here')).toBe(1);
    expect(count('second paragraph here')).toBe(1);
    expect(count('item one')).toBe(1);
    expect(count('item two')).toBe(1);
  });
});
