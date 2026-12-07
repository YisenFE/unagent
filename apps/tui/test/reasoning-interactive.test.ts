import { PassThrough } from 'node:stream';
import type { SessionEvent } from '@unagent/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import { TuiApp } from '../src/index.ts';
import { VirtualTerminal } from './vt.ts';

let app: TuiApp | undefined;

afterEach(() => app?.close());

describe('interactive reasoning fallback', () => {
  it('renders reasoning as stable narration before the following tool row', () => {
    const input = new PassThrough();
    const output = new PassThrough();
    let raw = '';
    output.on('data', (chunk: Buffer) => {
      raw += chunk.toString('utf8');
    });

    app = new TuiApp({
      socketPath: '/tmp/unagent-not-running.sock',
      cwd: '/tmp',
      input,
      output,
      interactive: true,
      color: false,
      columns: () => 100,
    });

    const harness = app as unknown as {
      client: { options: { onReasoning: (turnId: string, text: string) => void } };
      onEvent(event: SessionEvent): void;
    };

    harness.client.options.onReasoning('turn-1', '我先检查渲染链路。');
    harness.onEvent({
      seq: 1,
      at: 1,
      sessionId: 's1',
      type: 'model/message',
      turnId: 'turn-1',
      step: 0,
      partial: false,
      message: { text: '', toolCalls: [], reasoning: '我先检查渲染链路。' },
    } as unknown as SessionEvent);
    harness.onEvent({
      seq: 2,
      at: 2,
      sessionId: 's1',
      type: 'tool/requested',
      turnId: 'turn-1',
      callId: 'call-1',
      name: 'read_file',
      args: { path: 'apps/tui/src/app.ts' },
    } as unknown as SessionEvent);

    const vt = new VirtualTerminal(100);
    vt.write(raw);
    const painted = vt.screen().join('\n');
    expect(painted).toContain('我先检查渲染链路。');
    expect(painted).toContain('read_file');
    expect(painted.indexOf('我先检查渲染链路。')).toBeLessThan(painted.indexOf('read_file'));
  });
});
