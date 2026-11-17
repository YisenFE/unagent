import type { ApprovalScope, InputId, RequestId, SessionEvent, SessionId, SessionSnapshot, SessionView, TurnId } from '@unagent/contracts';

export const PROTOCOL_VERSION = 1;
export const SUPPORTED_VERSIONS: readonly number[] = [1];

/** Capabilities a server may announce; clients ignore ones they do not know. */
export type Capability = 'session.resume' | 'session.resync' | 'approval.multi-client';

export interface AttachResult {
  sessionId: SessionId;
  state: SessionView;
  lastSeq: number;
  /** Either the events after `afterSeq`, or a snapshot when the client is too far behind. */
  events: SessionEvent[];
  snapshot: SessionSnapshot | null;
}

export interface Methods {
  initialize: {
    params: { protocolVersion: number; client: { name: string }; capabilities: string[] };
    result: { protocolVersion: number; server: { name: string }; capabilities: Capability[] };
  };
  'session.create': { params: { cwd: string }; result: AttachResult };
  'session.attach': { params: { sessionId: SessionId; afterSeq: number }; result: AttachResult };
  'session.resume': { params: { sessionId: SessionId; afterSeq: number }; result: AttachResult };
  'session.resync': { params: { sessionId: SessionId; afterSeq: number }; result: AttachResult };
  'turn.submit': { params: { sessionId: SessionId; text: string }; result: { inputId: InputId } };
  'turn.interrupt': { params: { sessionId: SessionId }; result: { interrupted: boolean } };
  'approval.respond': {
    params: { sessionId: SessionId; requestId: RequestId; decision: 'allow' | 'deny'; scope: ApprovalScope };
    result: { accepted: true };
  };
}
export type MethodName = keyof Methods;

export interface Notifications {
  'session.event': { sessionId: SessionId; event: SessionEvent };
  'session.delta': { sessionId: SessionId; turnId: TurnId; text: string };
}
export type NotificationName = keyof Notifications;
