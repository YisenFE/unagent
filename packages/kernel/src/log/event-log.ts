import {
  DURABLE_EVENTS,
  HarnessError,
  type SessionEvent,
  type SessionEventDraft,
  type SessionId,
  type SessionLogHandle,
} from '@unagent/contracts';

export type EventListener = (event: SessionEvent) => void;

/**
 * Single writer for one session. Assigns seq, serializes notification in seq
 * order and persists in batches.
 *
 * Seq is assigned synchronously by `append`, so concurrent callers receive seq
 * in call order. Notifications run on a separate chain: a later event cannot
 * overtake an earlier one while an earlier durable batch is still fsyncing.
 * A durable event is dispatched only after the flush promise for the batch that
 * contains it succeeds; the store handle contract guarantees that resolution
 * happens after fsync. Non-durable events are ready immediately, but still
 * wait their turn in the notification chain. `append` of a durable event
 * resolves after that batch is fsynced; any write failure poisons the log.
 */
export class EventLog {
  readonly sessionId: SessionId;
  private readonly handle: SessionLogHandle;
  private readonly committed: SessionEvent[];
  private readonly pending: SessionEvent[] = [];
  private readonly listeners = new Set<EventListener>();
  private writeChain: Promise<void> = Promise.resolve();
  private notificationChain: Promise<void> = Promise.resolve();
  private notificationsStopped = false;
  private flushScheduled = false;
  private failure: unknown = undefined;
  private readonly now: () => number;

  constructor(sessionId: SessionId, handle: SessionLogHandle, existing: readonly SessionEvent[], now: () => number = Date.now) {
    this.sessionId = sessionId;
    this.handle = handle;
    this.committed = [...existing];
    this.now = now;
  }

  get events(): readonly SessionEvent[] {
    return this.committed;
  }

  get lastSeq(): number {
    return this.committed.at(-1)?.seq ?? 0;
  }

  subscribe(listener: EventListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async append(draft: SessionEventDraft): Promise<SessionEvent> {
    if (this.failure !== undefined) {
      throw new HarnessError('log_corrupt', `session ${this.sessionId} log is not writable`, { cause: this.failure });
    }
    const event = { ...draft, seq: this.lastSeq + 1, at: this.now(), sessionId: this.sessionId } as SessionEvent;
    this.committed.push(event);
    this.pending.push(event);
    const durable = DURABLE_EVENTS.has(event.type);
    const durability = durable ? this.flush() : undefined;
    this.enqueueNotification(event, durability);
    if (durability !== undefined) await durability;
    else this.scheduleFlush();
    return event;
  }

  /** Writes everything pending; fsyncs when the batch contains a durable event. */
  flush(): Promise<void> {
    const write = this.writeChain.then(async () => {
      const batch = this.pending.splice(0);
      if (batch.length === 0 || this.failure !== undefined) return;
      const durable = batch.some((event) => DURABLE_EVENTS.has(event.type));
      try {
        await this.handle.append(batch, { durable });
      } catch (error) {
        this.failure = error;
      }
    });
    this.writeChain = write;
    return write.then(() => {
      if (this.failure !== undefined) {
        throw new HarnessError('log_corrupt', `session ${this.sessionId} log write failed`, { cause: this.failure });
      }
    });
  }

  async close(): Promise<void> {
    try {
      await this.flush();
    } finally {
      await this.notificationChain;
      await this.handle.close();
    }
  }

  putBlob(text: string): Promise<string> {
    return this.handle.putBlob(text);
  }

  getBlob(locator: string): Promise<string> {
    return this.handle.getBlob(locator);
  }

  putBlobBytes(data: Uint8Array): Promise<{ locator: string; sha256: string }> {
    return this.handle.putBlobBytes(data);
  }

  getBlobBytes(locator: string): Promise<Uint8Array> {
    return this.handle.getBlobBytes(locator);
  }

  private enqueueNotification(event: SessionEvent, durability?: Promise<void>): void {
    // Normalize flush failure so one gate cannot reject or break the chain.
    // The original flush promise still rejects for the corresponding append.
    const ready = durability === undefined ? Promise.resolve(true) : durability.then(() => true, () => false);
    this.notificationChain = this.notificationChain.then(async () => {
      if (this.notificationsStopped) return;
      const durable = await ready;
      if (!durable) {
        // The failed event and every later event are after a log poison point;
        // do not deliver notifications for records that may not be durable.
        this.notificationsStopped = true;
        return;
      }
      this.notifyListeners(event);
    });
  }

  private notifyListeners(event: SessionEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // A broken observer must not prevent ordered delivery to later listeners/events.
      }
    }
  }

  private scheduleFlush(): void {
    if (this.flushScheduled) return;
    this.flushScheduled = true;
    setImmediate(() => {
      this.flushScheduled = false;
      // Errors surface on the next append or durable flush via `failure`.
      this.flush().catch(() => undefined);
    });
  }
}
