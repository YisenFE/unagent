import type { Readable, Writable } from 'node:stream';
import type { SessionId } from '@unagent/contracts';

/** What `main` hands to the terminal client. */
export interface TuiOptions {
  socketPath: string;
  cwd: string;
  sessionId?: SessionId;
  input: Readable;
  output: Writable;
  reconnectDelayMs?: number;
  /** Raw-mode editing with a redrawn input box; defaults to true when both streams are TTYs. */
  interactive?: boolean;
  /** Defaults to `interactive` unless NO_COLOR is set. */
  color?: boolean;
  columns?: () => number;
}
