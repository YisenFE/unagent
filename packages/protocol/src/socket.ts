import { createConnection } from 'node:net';

/** True when something accepts connections on the Unix socket or Windows named-pipe endpoint. */
export const canConnect = (socketPath: string): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = createConnection(socketPath);
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
  });
