import { createInterface, type Interface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import type { EventOf, SessionEvent, SessionId, SessionSnapshot } from '@unagent/contracts';
import { approvalPrompt, renderEvent, renderSnapshot } from './render.ts';
import { SessionClient } from './session-client.ts';

export interface TuiOptions {
  socketPath: string;
  cwd: string;
  sessionId?: SessionId;
  input: Readable;
  output: Writable;
  reconnectDelayMs?: number;
}

const DOUBLE_PRESS_MS = 1500;

/** Line-mode terminal client: streams text, shows tool calls, asks for approvals. */
export class TuiApp {
  readonly client: SessionClient;
  private readonly output: Writable;
  private readonly rl: Interface;
  private readonly ownInputs: string[] = [];
  private pendingApproval: Pick<EventOf<'approval/requested'>, 'requestId' | 'name' | 'args'> | null = null;
  private running = false;
  private streamed = false;
  private lastSigint = 0;
  private closedResolve: (() => void) | undefined;
  readonly closed: Promise<void>;

  constructor(options: TuiOptions) {
    this.output = options.output;
    this.closed = new Promise((resolve) => (this.closedResolve = resolve));
    this.rl = createInterface({ input: options.input, output: options.output, terminal: false });
    this.client = new SessionClient({
      socketPath: options.socketPath,
      cwd: options.cwd,
      sessionId: options.sessionId,
      reconnectDelayMs: options.reconnectDelayMs,
      onEvent: (event) => this.onEvent(event),
      onDelta: (_turnId, text) => {
        this.streamed = true;
        this.output.write(text);
      },
      onStatus: (message) => this.print(`[${message}]`),
      onSnapshot: (snapshot) => this.onSnapshot(snapshot),
    });
    this.rl.on('line', (line) => void this.onLine(line.trim()));
    this.rl.on('SIGINT', () => void this.onInterruptKey());
    this.rl.on('close', () => this.close());
  }

  async start(): Promise<void> {
    await this.client.start();
    this.print(`[session ${this.client.sessionId ?? '?'}; Ctrl-C interrupts, /quit exits]`);
  }

  /** Ctrl-C: interrupt a running turn; when idle, a second press within 1.5s exits. */
  async onInterruptKey(): Promise<void> {
    if (this.running) {
      const { interrupted } = await this.client.interrupt();
      this.print(interrupted ? '[interrupt requested]' : '[nothing to interrupt]');
      return;
    }
    const now = Date.now();
    if (now - this.lastSigint < DOUBLE_PRESS_MS) this.close();
    else this.print('[press Ctrl-C again to exit]');
    this.lastSigint = now;
  }

  close(): void {
    this.client.stop();
    this.rl.close();
    this.closedResolve?.();
  }

  private async onLine(line: string): Promise<void> {
    try {
      if (this.pendingApproval !== null) await this.answerApproval(line);
      else if (line === '/quit') this.close();
      else if (line !== '') {
        this.ownInputs.push(line);
        await this.client.submit(line);
      }
    } catch (error) {
      this.print(`[error: ${error instanceof Error ? error.message : String(error)}]`);
    }
  }

  private async answerApproval(line: string): Promise<void> {
    const request = this.pendingApproval;
    if (request === null) return;
    const answer = { y: ['allow', 'once'], a: ['allow', 'session'], n: ['deny', 'once'] } as const;
    const choice = answer[line.toLowerCase() as keyof typeof answer] as (typeof answer)[keyof typeof answer] | undefined;
    if (choice === undefined) {
      this.output.write(approvalPrompt(request.name, request.args));
      return;
    }
    await this.client.respond(request.requestId, choice[0], choice[1]);
  }

  private onEvent(event: SessionEvent): void {
    if (event.type === 'turn/started') this.running = true;
    if (event.type === 'turn/completed') this.running = false;
    if (event.type === 'input/accepted' && this.ownInputs[0] === event.text) {
      this.ownInputs.shift();
      return;
    }
    if (event.type === 'approval/requested') {
      this.pendingApproval = event;
      this.output.write(approvalPrompt(event.name, event.args));
      return;
    }
    if (event.type === 'approval/resolved' && this.pendingApproval?.requestId === event.requestId) this.pendingApproval = null;
    const line = renderEvent(event, this.streamed);
    if (event.type === 'model/message') this.streamed = false;
    if (line !== null) this.print(line);
  }

  private onSnapshot(snapshot: SessionSnapshot): void {
    this.running = snapshot.state === 'running';
    for (const line of renderSnapshot(snapshot)) this.print(line);
    const [pending] = snapshot.pendingApprovals;
    if (pending !== undefined) {
      this.pendingApproval = pending;
      this.output.write(approvalPrompt(pending.name, pending.args));
    }
  }

  private print(line: string): void {
    this.output.write(`${line}\n`);
  }
}
