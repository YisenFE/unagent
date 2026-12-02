import type { SessionId } from '@unagent/contracts';

/** Counts long-lived RPC connections that have attached to at least one session. */
export class AttachmentRegistry {
  private readonly sessionsByConnection = new Map<number, Set<SessionId>>();

  /** Returns true when this is a new (connection, session) attachment. */
  attach(connectionId: number, sessionId: SessionId): boolean {
    let sessions = this.sessionsByConnection.get(connectionId);
    if (sessions === undefined) {
      sessions = new Set<SessionId>();
      this.sessionsByConnection.set(connectionId, sessions);
    }
    if (sessions.has(sessionId)) return false;
    sessions.add(sessionId);
    return true;
  }

  detachConnection(connectionId: number): void {
    this.sessionsByConnection.delete(connectionId);
  }

  /** Distinct TUI/RPC connections with at least one session attachment. */
  get clientCount(): number {
    return this.sessionsByConnection.size;
  }

  /** Number of connection/session attachments, including multiple sessions per client. */
  get attachmentCount(): number {
    let total = 0;
    for (const sessions of this.sessionsByConnection.values()) total += sessions.size;
    return total;
  }
}
