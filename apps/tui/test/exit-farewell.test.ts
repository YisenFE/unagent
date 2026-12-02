import { PassThrough } from 'node:stream';
import { FakeModel } from '@unagent/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { startTestDaemon, type TestDaemon } from '../../../test/support/daemon.ts';
import { TuiApp } from '../src/app.ts';
import { VirtualTerminal } from './vt.ts';

let daemon: TestDaemon | undefined;
afterEach(async () => {
  await daemon?.stop();
  daemon = undefined;
});

describe('exit farewell', () => {
  it('clears composed commands and leaves only the gray resume line', async () => {
    daemon = await startTestDaemon({ model: new FakeModel([]) });
    const input = new PassThrough();
    const output = new PassThrough();
    const vt = new VirtualTerminal(100);
    output.on('data', (chunk: Buffer) => vt.write(chunk.toString('utf8')));
    const app = new TuiApp({
      socketPath: daemon.server.socketPath,
      cwd: '/tmp',
      input,
      output,
      interactive: true,
      color: false,
      columns: () => 100,
    });
    await app.start();
    input.write('SECRET_DRAFT_COMMAND');
    app.close();
    await app.closed;

    const screen = vt.screen().join('\n');
    const id = app.client.sessionId ?? '';
    expect(id).not.toBe('');
    expect(screen).toContain(`unagent resume ${id}`);
    expect(screen).not.toContain('SECRET_DRAFT_COMMAND');
  });
});
