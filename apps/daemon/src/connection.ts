import { isAbsolute } from 'node:path';
import type { SessionId } from '@unagent/contracts';
import { projectSnapshot, type Kernel, type Principal, type Session } from '@unagent/kernel';
import {
  PROTOCOL_VERSION,
  RpcError,
  SUPPORTED_VERSIONS,
  paramsObject,
  readEnum,
  readInteger,
  readRequestId,
  readSessionId,
  readString,
  type AttachResult,
  type Capability,
  type RpcPeer,
} from '@unagent/protocol';

export const SERVER_CAPABILITIES: Capability[] = ['session.resume', 'session.resync', 'approval.multi-client'];

/** A client further behind than this gets a snapshot instead of an event replay. */
export const RESYNC_THRESHOLD = 1_000;

/** One client connection: protocol methods mapped onto the kernel command bus. */
export class ClientConnection {
  private readonly kernel: Kernel;
  private readonly peer: RpcPeer;
  private readonly principal: Principal;
  private readonly subscriptions = new Map<SessionId, () => void>();
  private initialized = false;

  constructor(kernel: Kernel, peer: RpcPeer, principal: Principal) {
    this.kernel = kernel;
    this.peer = peer;
    this.principal = principal;
    peer.onRequest = (method, params) => this.handle(method, params);
  }

  close(): void {
    for (const unsubscribe of this.subscriptions.values()) unsubscribe();
    this.subscriptions.clear();
    this.peer.close();
  }

  protected attach(session: Session, afterSeq: number, forceSnapshot = false): AttachResult {
    if (!this.subscriptions.has(session.id)) {
      const unsubscribe = session.subscribe((update) => {
        if (update.kind === 'event') this.peer.notify('session.event', { sessionId: session.id, event: update.event });
        else this.peer.notify('session.delta', { sessionId: session.id, turnId: update.turnId, text: update.text });
      });
      this.subscriptions.set(session.id, unsubscribe);
    }
    const state = session.state === 'running' ? 'running' : 'idle';
    const lastSeq = session.log.lastSeq;
    if (forceSnapshot || lastSeq - afterSeq > RESYNC_THRESHOLD) {
      return { sessionId: session.id, state, lastSeq, events: [], snapshot: projectSnapshot(session.log.events, state) };
    }
    return { sessionId: session.id, state, lastSeq, events: session.log.events.filter((event) => event.seq > afterSeq), snapshot: null };
  }

  protected async handle(method: string, raw: unknown): Promise<unknown> {
    if (method === 'initialize') return this.initialize(paramsObject(raw));
    if (!this.initialized) throw new RpcError('not_initialized', 'call initialize first');
    const params = paramsObject(raw);
    const { bus } = this.kernel;
    switch (method) {
      case 'session.create': {
        const cwd = readString(params, 'cwd');
        if (!isAbsolute(cwd)) throw new RpcError('invalid_params', '"cwd" must be an absolute path');
        return this.attach(await bus.create(this.principal, cwd), 0);
      }
      case 'session.attach':
        return this.attach(bus.read(this.principal, readSessionId(params)), readInteger(params, 'afterSeq', 0));
      case 'session.resume':
        return this.attach(await bus.resume(this.principal, readSessionId(params)), readInteger(params, 'afterSeq', 0));
      case 'session.resync':
        return this.attach(bus.read(this.principal, readSessionId(params)), 0, true);
      case 'turn.submit':
        return { inputId: await bus.submit(this.principal, readSessionId(params), readString(params, 'text')) };
      case 'turn.interrupt':
        return { interrupted: bus.interrupt(this.principal, readSessionId(params)) };
      case 'approval.respond':
        bus.approve(
          this.principal,
          readSessionId(params),
          readRequestId(params),
          readEnum(params, 'decision', ['allow', 'deny'] as const),
          readEnum(params, 'scope', ['once', 'session'] as const),
        );
        return { accepted: true };
      default:
        throw new RpcError('method_not_found', `unknown method ${method}`);
    }
  }

  private initialize(params: Record<string, unknown>): unknown {
    const version = readInteger(params, 'protocolVersion');
    if (!SUPPORTED_VERSIONS.includes(version)) {
      throw new RpcError('version_unsupported', `protocol v${version} is not supported; server speaks ${SUPPORTED_VERSIONS.join(', ')}`);
    }
    this.initialized = true;
    return { protocolVersion: PROTOCOL_VERSION, server: { name: 'unagent-daemon' }, capabilities: SERVER_CAPABILITIES };
  }
}
