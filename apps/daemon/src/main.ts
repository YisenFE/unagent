import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { createKernel } from '@unagent/kernel';
import { defaultProfile, loadProfileFile } from './profile.ts';
import { startServer } from './server.ts';

const { values } = parseArgs({
  options: {
    'data-dir': { type: 'string' },
    socket: { type: 'string' },
    profile: { type: 'string' },
  },
});

const dataDir = resolve(values['data-dir'] ?? process.env.UNAGENT_HOME ?? join(homedir(), '.unagent'));
const socketPath = resolve(values.socket ?? join(dataDir, 'daemon.sock'));
const plugins = values.profile === undefined ? defaultProfile(dataDir, process.env) : await loadProfileFile(values.profile);

const kernel = await createKernel({ plugins }).catch((error: unknown) => {
  console.error(`unagent-daemon: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
const server = await startServer(kernel, socketPath);
console.log(`unagent-daemon listening on ${socketPath}`);

let stopping = false;
const shutdown = async (signal: string): Promise<void> => {
  if (stopping) return;
  stopping = true;
  console.log(`unagent-daemon: ${signal}, shutting down`);
  await server.close();
  await kernel.dispose();
  process.exit(0);
};
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
