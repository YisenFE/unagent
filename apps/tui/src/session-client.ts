import { createConnection, type Socket } from 'node:net';
import type { ApprovalScope, CommandInfo, CommandResult, CompactProgress, RequestId, SessionEvent, SessionId, SessionInfo, SessionSnapshot, AgentRef, AgentStatus, TurnId, UserInputDecision } from '@unagent/contracts';
import { LineDecoder, PROTOCOL_VERSION, RpcPeer, typedClient, type AttachResult, type TypedClient } from '@unagent/protocol';

export interface SessionClientOptions {
  socketPath: string;
  cwd: string;
  sessionId?: SessionId;
  reconnectDelayMs?: number;
  onEvent(event: SessionEvent): void;
  onDelta(turnId: TurnId, text: string): void;
  /** Thinking text; optional so simple clients can ignore it. */
  onReasoning?(turnId: TurnId, text: string): void;
  /** Ephemeral automatic-compaction progress. */
  onCompact?(progress: CompactProgress): void;
  onStatus(message: string): void;
  /** Called instead of a long replay when the daemon sends a snapshot. */
  onSnapshot(snapshot: SessionSnapshot): void;
  /** Model, approval policy and context limit, sent on every (re)attach. */
  onInfo?(info: SessionInfo | undefined): void;
  /** Slash commands the session's plugins provide; [] when the daemon has none. */
  onCommands?(commands: CommandInfo[]): void;
  /** An event of a subagent below the attached session. */
  onSubagentEvent?(subagent: AgentRef, event: SessionEvent): void;
  onSubagentChanged?(change: 'opened' | 'closed', subagent: AgentRef): void;
  /** Open subagents and their pending approvals, sent on every (re)attach. */
  onSubagents?(statuses: AgentStatus[]): void;
}

/**
 * Keeps one session attached across disconnects. Events are applied in seq
 * order exactly once: notifications that race the attach reply are buffered.
 */
export class SessionClient {
  sessionId: SessionId | undefined;
  lastSeq = 0;
  private readonly options: SessionClientOptions;
  private client: TypedClient | undefined;
  private socket: Socket | undefined;
  private stopped = false;
  private connectedOnce: (() => void) | undefined;

  constructor(options: SessionClientOptions) {
    this.options = options;
    this.sessionId = options.sessionId;
  }

  /** Resolves after the first successful attach; keeps reconnecting afterwards. */
  start(): Promise<void> {
    return new Promise((resolve) => {
      this.connectedOnce = resolve;
      void this.connect();
    });
  }

  stop(): void {
    this.stopped = true;
    this.socket?.destroy();
  }

  submit(text: string): Promise<unknown> {
    return this.require().call('turn.submit', { sessionId: this.requireSession(), text });
  }

  interrupt(): Promise<{ interrupted: boolean }> {
    return this.require().call('turn.interrupt', { sessionId: this.requireSession() });
  }

  runCommand(name: string, args: string): Promise<CommandResult> {
    return this.require().call('command.run', { sessionId: this.requireSession(), name, args });
  }

  /** Fetches the command list again; plugins can add commands at runtime (installed packages). */
  async refreshCommands(): Promise<void> {
    const { commands } = await this.require().call('command.list', { sessionId: this.requireSession() });
    this.options.onCommands?.(commands);
  }

  /** Every logged event of an open agent below the attached session. */
  async agentHistory(agentId: SessionId): Promise<SessionEvent[]> {
    return (await this.require().call('agent.history', { sessionId: this.requireSession(), agentId })).events;
  }

  /** Answers an approval of the attached session, or of a subagent when `sessionId` is the subagent's. */
  respond(requestId: RequestId, decision: 'allow' | 'deny', scope: ApprovalScope, sessionId?: SessionId): Promise<unknown> {
    return this.require().call('approval.respond', { sessionId: sessionId ?? this.requireSession(), requestId, decision, scope });
  }

  /** Answers an ask_human request of the attached session or a subagent. */
  respondUserInput(requestId: RequestId, decision: UserInputDecision, sessionId?: SessionId): Promise<unknown> {
    return this.require().call('userInput.respond', { sessionId: sessionId ?? this.requireSession(), requestId, decision });
  }

  private async connect(): Promise<void> {
    if (this.stopped) return;
    try {
      await this.attach(await this.open());
      this.connectedOnce?.();
      this.connectedOnce = undefined;
    } catch (error) {
      this.client = undefined;
      this.socket?.destroy();
      this.options.onStatus(`connection failed (${error instanceof Error ? error.message : String(error)}); retrying`);
      this.retry();
    }
  }

  private retry(): void {
    if (!this.stopped) setTimeout(() => void this.connect(), this.options.reconnectDelayMs ?? 500);
  }

  private open(): Promise<Socket> {
    return new Promise((resolve, reject) => {
      const socket = createConnection(this.options.socketPath);
      socket.once('connect', () => resolve(socket));
      socket.once('error', reject);
    });
  }

  private async attach(socket: Socket): Promise<void> {
    this.socket = socket;
    socket.setEncoding('utf8');
    const peer = new RpcPeer((line) => void socket.write(line));
    const decoder = new LineDecoder();
    socket.on('data', (chunk: string) => decoder.push(chunk).forEach((line) => peer.receive(line)));
    socket.on('error', () => undefined);
    let attached = false;
    socket.on('close', () => {
      peer.close();
      this.client = undefined;
      // Before attach completes, the failed call makes connect() retry.
      if (attached && !this.stopped) {
        this.options.onStatus('disconnected from daemon; reconnecting');
        this.retry();
      }
    });
    let buffered: SessionEvent[] | null = [];
    const client = typedClient(peer);
    client.on('session.event', ({ sessionId, event }) => {
      if (sessionId !== this.sessionId) return;
      if (buffered === null) this.apply(event);
      else buffered.push(event);
    });
    client.on('session.delta', ({ sessionId, turnId, text }) => {
      if (sessionId === this.sessionId && buffered === null) this.options.onDelta(turnId, text);
    });
    client.on('session.reasoning', ({ sessionId, turnId, text }) => {
      if (sessionId === this.sessionId && buffered === null) this.options.onReasoning?.(turnId, text);
    });
    client.on('session.compact', ({ sessionId, progress }) => {
      if (sessionId === this.sessionId && buffered === null) this.options.onCompact?.(progress);
    });
    client.on('agent.event', ({ sessionId, subagent, event }) => {
      if (sessionId === this.sessionId) this.options.onSubagentEvent?.(subagent, event);
    });
    client.on('agent.changed', ({ sessionId, change, subagent }) => {
      if (sessionId === this.sessionId) this.options.onSubagentChanged?.(change, subagent);
    });
    await client.call('initialize', { protocolVersion: PROTOCOL_VERSION, client: { name: 'unagent-tui' }, capabilities: [] });
    const result: AttachResult = this.sessionId === undefined
      ? await client.call('session.create', { cwd: this.options.cwd })
      : await client.call('session.resume', { sessionId: this.sessionId, afterSeq: this.lastSeq });
    this.sessionId = result.sessionId;
    this.options.onInfo?.(result.info);
    this.options.onSubagents?.(result.subagents ?? []);
    client.call('command.list', { sessionId: result.sessionId }).then(
      ({ commands }) => this.options.onCommands?.(commands),
      () => this.options.onCommands?.([]),
    );
    if (result.snapshot !== null) {
      this.lastSeq = result.snapshot.lastSeq;
      this.options.onSnapshot(result.snapshot);
    }
    for (const event of [...result.events, ...buffered].sort((a, b) => a.seq - b.seq)) this.apply(event);
    buffered = null;
    this.client = client;
    attached = true;
  }

  private apply(event: SessionEvent): void {
    if (event.seq <= this.lastSeq) return;
    this.lastSeq = event.seq;
    this.options.onEvent(event);
  }

  private require(): TypedClient {
    if (this.client === undefined) throw new Error('not connected to the daemon');
    return this.client;
  }

  private requireSession(): SessionId {
    if (this.sessionId === undefined) throw new Error('no session');
    return this.sessionId;
  }
}
