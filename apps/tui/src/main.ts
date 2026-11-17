import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { asSessionId } from '@unagent/contracts';
import { TuiApp } from './app.ts';

const { values } = parseArgs({ options: { socket: { type: 'string' }, session: { type: 'string' }, cwd: { type: 'string' } } });
const dataDir = process.env.UNAGENT_HOME ?? join(homedir(), '.unagent');

const app = new TuiApp({
  socketPath: resolve(values.socket ?? join(dataDir, 'daemon.sock')),
  cwd: resolve(values.cwd ?? process.cwd()),
  sessionId: values.session === undefined ? undefined : asSessionId(values.session),
  input: process.stdin,
  output: process.stdout,
});
// Line mode reads stdin without a TTY readline, so Ctrl-C arrives as a process signal.
process.on('SIGINT', () => void app.onInterruptKey());
await app.start();
await app.closed;
process.exit(0);
