/**
 * Stands in for a daemon built before version checks: answers initialize
 * without build info or daemon.control, and exits on SIGTERM.
 *   node old-daemon.ts <socketPath> apps/daemon/src/main.ts
 * The last argument only puts the daemon entry into the command line, which
 * is how the launcher recognizes a daemon process.
 */
import { createServer } from 'node:net';
import { LineDecoder, RpcPeer } from '@unagent/protocol';

const [socketPath] = process.argv.slice(2);
if (socketPath === undefined) process.exit(2);
const server = createServer((socket) => {
  socket.setEncoding('utf8');
  const peer = new RpcPeer((line) => void socket.write(line));
  const decoder = new LineDecoder();
  peer.onRequest = async (method) => {
    if (method === 'initialize') return { protocolVersion: 1, server: { name: 'unagent-daemon' }, capabilities: ['session.resume'] };
    throw new Error(`unknown method ${method}`);
  };
  socket.on('data', (chunk: string) => decoder.push(chunk).forEach((line) => peer.receive(line)));
  socket.on('error', () => undefined);
});
server.listen(socketPath, () => console.log('old daemon listening'));
process.on('SIGTERM', () => server.close(() => process.exit(0)));
