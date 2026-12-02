import { readFile } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { restartRequiredSettingsHash } from '@unagent/daemon/settings-policy';
import { LineDecoder, PROTOCOL_VERSION, RpcPeer, hashText, typedClient, type Capability, type ServerInfo } from '@unagent/protocol';

export interface DaemonProbe {
  server: ServerInfo;
  capabilities: Capability[];
  /** `null` when the daemon cannot report it (no daemon.control). */
  activeTurns: number | null;
  /** Live TUI/RPC connections attached to a session; `null` for old daemons. */
  attachedClients: number | null;
  /** Asks again; `null` without daemon.control. */
  currentStatus(): Promise<{ activeTurns: number; attachedClients: number } | null>;
  /** Asks again; `null` without daemon.control. */
  currentActiveTurns(): Promise<number | null>;
  /** Asks the daemon to exit; resolves with whether it accepted. */
  shutdown(reason: string, force?: boolean): Promise<boolean>;
  close(): void;
}

/** Opens a short-lived control connection and reads what the daemon reports about itself. */
export const probeDaemon = async (socketPath: string): Promise<DaemonProbe> => {
  const socket = createConnection(socketPath);
  await new Promise<void>((resolve, reject) => {
    socket.once('connect', resolve);
    socket.once('error', reject);
  });
  socket.setEncoding('utf8');
  const peer = new RpcPeer((line) => void socket.write(line));
  const decoder = new LineDecoder();
  socket.on('data', (chunk: string) => decoder.push(chunk).forEach((line) => peer.receive(line)));
  socket.on('error', () => undefined);
  socket.on('close', () => peer.close());
  const client = typedClient(peer);
  try {
    const hello = await client.call('initialize', { protocolVersion: PROTOCOL_VERSION, client: { name: 'unagent-launcher' }, capabilities: [] });
    const control = hello.capabilities.includes('daemon.control');
    const status = control ? await client.call('daemon.status', {}) : null;
    const activeTurns = status?.activeTurns ?? null;
    const attachedClients = status?.attachedClients ?? (control ? 0 : null);
    const currentStatus = async () => {
      if (!control) return null;
      const next = await client.call('daemon.status', {});
      return { activeTurns: next.activeTurns, attachedClients: next.attachedClients ?? 0 };
    };
    return {
      server: hello.server,
      capabilities: hello.capabilities,
      activeTurns,
      attachedClients,
      currentStatus,
      currentActiveTurns: async () => (await currentStatus())?.activeTurns ?? null,
      shutdown: async (reason: string, force = false) =>
        (await client.call('daemon.shutdown', force ? { reason, force: true } : { reason })).accepted,
      close: () => socket.destroy(),
    };
  } catch (error) {
    socket.destroy();
    throw error;
  }
};

const fileHash = async (path: string): Promise<string | null> => {
  try {
    return hashText(await readFile(path, 'utf8'));
  } catch {
    return null;
  }
};

/** Why a running daemon no longer matches this checkout and its settings file; empty when it matches. */
export const staleReasons = async (server: ServerInfo, expectedBuild: string): Promise<string[]> => {
  const reasons: string[] = [];
  if (server.build === undefined) reasons.push('the daemon predates version checks');
  else if (server.build !== expectedBuild) reasons.push(`the daemon runs older code (build ${server.build}, current ${expectedBuild})`);
  if (server.settings !== undefined && server.settings !== null) {
    // New daemons report a hash excluding keys reloaded per session. Old daemons only
    // report the whole-file hash, so preserve the conservative restart behavior.
    const currentHash = server.settings.restartHash === undefined
      ? await fileHash(server.settings.path)
      : await restartRequiredSettingsHash(server.settings.path);
    const expectedHash = server.settings.restartHash === undefined ? server.settings.hash : server.settings.restartHash;
    if (currentHash !== expectedHash) {
      reasons.push(`${server.settings.path} changed since the daemon started`);
    }
  }
  return reasons;
};
