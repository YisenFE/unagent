import { RpcError, toRpcError, type RpcErrorData } from './errors.ts';

type Id = number | string;
interface WireError {
  code: number;
  message: string;
  data?: RpcErrorData;
}
interface WireMessage {
  jsonrpc?: string;
  id?: Id | null;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: WireError;
}

export type RequestHandler = (method: string, params: unknown) => Promise<unknown>;
export type NotificationHandler = (method: string, params: unknown) => void;

/** Error returned by the remote side; keeps the protocol's `kind` and `retryable`. */
export class RemoteError extends Error {
  readonly code: number;
  readonly data: RpcErrorData | undefined;

  constructor(error: WireError) {
    super(error.message);
    this.name = 'RemoteError';
    this.code = error.code;
    this.data = error.data;
  }
}

/** Splits a byte stream into newline-delimited JSON frames. */
export class LineDecoder {
  private buffer = '';

  push(chunk: string): string[] {
    this.buffer += chunk;
    const lines = this.buffer.split('\n');
    this.buffer = lines.pop() ?? '';
    return lines.filter((line) => line.trim() !== '');
  }
}

const parse = (line: string): WireMessage | null => {
  try {
    const value: unknown = JSON.parse(line);
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as WireMessage) : null;
  } catch {
    return null;
  }
};

/**
 * Symmetric JSON-RPC 2.0 endpoint over a line transport. Unknown fields are
 * ignored; unknown notifications are dropped; unknown methods get -32601.
 */
export class RpcPeer {
  private readonly send: (line: string) => void;
  private readonly pending = new Map<Id, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  private nextId = 1;
  private closed = false;
  onRequest: RequestHandler = async (method) => {
    throw new RpcError('method_not_found', `unknown method ${method}`);
  };
  onNotification: NotificationHandler = () => undefined;

  constructor(send: (line: string) => void) {
    this.send = send;
  }

  request(method: string, params: unknown): Promise<unknown> {
    if (this.closed) return Promise.reject(new Error('connection closed'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.write({ jsonrpc: '2.0', id, method, params });
    });
  }

  notify(method: string, params: unknown): void {
    if (!this.closed) this.write({ jsonrpc: '2.0', method, params });
  }

  receive(line: string): void {
    const message = parse(line);
    if (message === null) {
      this.write({ jsonrpc: '2.0', id: null, error: this.wireError(new RpcError('parse_error', 'invalid JSON')) });
      return;
    }
    if (typeof message.method === 'string') {
      if (message.id === undefined || message.id === null) this.onNotification(message.method, message.params);
      else void this.answer(message.id, message.method, message.params);
      return;
    }
    if (message.id === undefined || message.id === null) return;
    const waiter = this.pending.get(message.id);
    this.pending.delete(message.id);
    if (message.error !== undefined) waiter?.reject(new RemoteError(message.error));
    else waiter?.resolve(message.result);
  }

  close(reason = 'connection closed'): void {
    this.closed = true;
    for (const waiter of this.pending.values()) waiter.reject(new Error(reason));
    this.pending.clear();
  }

  private async answer(id: Id, method: string, params: unknown): Promise<void> {
    try {
      const result = await this.onRequest(method, params);
      this.write({ jsonrpc: '2.0', id, result: result ?? null });
    } catch (error) {
      this.write({ jsonrpc: '2.0', id, error: this.wireError(toRpcError(error)) });
    }
  }

  private wireError(error: RpcError): WireError {
    return { code: error.code, message: error.message, data: error.data };
  }

  private write(message: WireMessage): void {
    if (!this.closed) this.send(`${JSON.stringify(message)}\n`);
  }
}
