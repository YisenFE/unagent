import type { SessionEvent } from './events.ts';
import type { SessionId } from './ids.ts';

export interface LogHeader {
  formatVersion: number;
  sessionId: SessionId;
  createdAt: number;
}

export interface LoadedLog {
  header: LogHeader;
  events: SessionEvent[];
  /** Bytes dropped from an incomplete trailing record during recovery. */
  droppedBytes: number;
}

export interface SessionLogHandle {
  load(): Promise<LoadedLog>;
  /** Appends in order; when `durable` is true the call resolves only after fsync. */
  append(events: readonly SessionEvent[], options: { durable: boolean }): Promise<void>;
  putBlob(text: string): Promise<string>;
  getBlob(locator: string): Promise<string>;
  close(): Promise<void>;
}

export interface SessionStore {
  create(header: LogHeader): Promise<SessionLogHandle>;
  open(sessionId: SessionId): Promise<SessionLogHandle>;
  exists(sessionId: SessionId): Promise<boolean>;
  list(): Promise<SessionId[]>;
}
