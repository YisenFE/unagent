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
  type ServerInfo,
} from '@unagent/protocol';

export const SERVER_CAPABILITIES: Capability[] = ['session.resume', 'session.resync', 'approval.multi-client', 'daemon.control', 'commands'];

/** What the process that owns the server lets clients see and do. */
export interface DaemonControl {
  info: ServerInfo;
  /** Called after an accepted daemon.shutdown reply has been sent. */
  shutdown(reason: string): void;
}

export const DEFAULT_CONTROL: DaemonControl = { info: { name: 'unagent-daemon' }, shutdown: () => undefined };

/** A client further behind than this gets a snapshot instead of an event replay. */
export const RESYNC_THRESHOLD = 1_000;

/** One client connection: protocol methods mapped onto the kernel command bus. */
export class ClientConnection {
  private readonly kernel: Kernel;
  private readonly peer: RpcPeer;
  private readonly principal: Principal;
  private readonly subscriptions = new Map<SessionId, () => void>();
  private readonly control: DaemonControl;
  private initialized = false;

  constructor(kernel: Kernel, peer: RpcPeer, principal: Principal, control: DaemonControl = DEFAULT_CONTROL) {
    this.kernel = kernel;
    this.peer = peer;
    this.principal = principal;
    this.control = control;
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
        else if (update.kind === 'delta') this.peer.notify('session.delta', { sessionId: session.id, turnId: update.turnId, text: update.text });
        else this.peer.notify('session.reasoning', { sessionId: session.id, turnId: update.turnId, text: update.text });
      });
      this.subscriptions.set(session.id, unsubscribe);
    }
    const state = session.state === 'running' ? 'running' : 'idle';
    const lastSeq = session.log.lastSeq;
    const info = session.info();
    if (forceSnapshot || lastSeq - afterSeq > RESYNC_THRESHOLD) {
      return { sessionId: session.id, state, lastSeq, events: [], snapshot: projectSnapshot(session.log.events, state), info };
    }
    return { sessionId: session.id, state, lastSeq, events: session.log.events.filter((event) => event.seq > afterSeq), snapshot: null, info };
  }

  /** One entry per protocol method; `params` has already been checked to be an object. */
  private readonly methods: Record<string, (params: Record<string, unknown>) => unknown> = {
    'session.create': async (params) => {
      const cwd = readString(params, 'cwd');
      if (!isAbsolute(cwd)) throw new RpcError('invalid_params', '"cwd" must be an absolute path');
      return this.attach(await this.kernel.bus.create(this.principal, cwd), 0);
    },
    'session.attach': (params) => this.attach(this.kernel.bus.read(this.principal, readSessionId(params)), readInteger(params, 'afterSeq', 0)),
    'session.resume': async (params) =>
      this.attach(await this.kernel.bus.resume(this.principal, readSessionId(params)), readInteger(params, 'afterSeq', 0)),
    'session.resync': (params) => this.attach(this.kernel.bus.read(this.principal, readSessionId(params)), 0, true),
    'turn.submit': async (params) => ({ inputId: await this.kernel.bus.submit(this.principal, readSessionId(params), readString(params, 'text')) }),
    'turn.interrupt': (params) => ({ interrupted: this.kernel.bus.interrupt(this.principal, readSessionId(params)) }),
    'command.list': (params) => ({ commands: this.kernel.bus.listCommands(this.principal, readSessionId(params)) }),
    'command.run': (params) =>
      this.kernel.bus.runCommand(this.principal, readSessionId(params), readString(params, 'name'), typeof params.args === 'string' ? params.args : ''),
    'daemon.status': () => this.kernel.bus.status(this.principal),
    'daemon.shutdown': (params) => {
      const result = this.kernel.bus.canShutdown(this.principal);
      const reason = typeof params.reason === 'string' ? params.reason : 'client request';
      // Let the reply reach the client before the socket closes.
      if (result.accepted) setTimeout(() => this.control.shutdown(reason), 20);
      return result;
    },
    'approval.respond': (params) => {
      this.kernel.bus.approve(
        this.principal,
        readSessionId(params),
        readRequestId(params),
        readEnum(params, 'decision', ['allow', 'deny'] as const),
        readEnum(params, 'scope', ['once', 'session'] as const),
      );
      return { accepted: true };
    },
  };

  protected async handle(method: string, raw: unknown): Promise<unknown> {
    if (method === 'initialize') return this.initialize(paramsObject(raw));
    if (!this.initialized) throw new RpcError('not_initialized', 'call initialize first');
    const run = Object.hasOwn(this.methods, method) ? this.methods[method] : undefined;
    if (run === undefined) throw new RpcError('method_not_found', `unknown method ${method}`);
    return run(paramsObject(raw));
  }

  private initialize(params: Record<string, unknown>): unknown {
    const version = readInteger(params, 'protocolVersion');
    if (!SUPPORTED_VERSIONS.includes(version)) {
      throw new RpcError('version_unsupported', `protocol v${version} is not supported; server speaks ${SUPPORTED_VERSIONS.join(', ')}`);
    }
    this.initialized = true;
    return { protocolVersion: PROTOCOL_VERSION, server: this.control.info, capabilities: SERVER_CAPABILITIES };
  }
}
