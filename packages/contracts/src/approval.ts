import type { ApprovalScope, Risk } from './events.ts';
import type { CallId, JsonValue, RequestId, SessionId } from './ids.ts';
import type { ToolAnnotations } from './tool.ts';

export interface ApprovalRequest {
  requestId: RequestId;
  sessionId: SessionId;
  callId: CallId;
  toolName: string;
  args: JsonValue;
  annotations: ToolAnnotations;
  risk: Risk;
  expiresAt: number;
}

export interface ApprovalResponse {
  decision: 'allow' | 'deny';
  scope: ApprovalScope;
  /** Who decided: a client principal or a policy name. */
  by: string;
}

/**
 * Approval policy plugin. The kernel calls it for every tool call and treats a
 * missing approver, a thrown error or an expired request as deny (fail-closed).
 */
export interface Approver {
  request(request: ApprovalRequest, signal: AbortSignal): Promise<ApprovalResponse>;
  /** Policy summary for status displays; optional so simple approvers stay one function. */
  describe?(): ApprovalPolicyInfo;
}

export interface ApprovalPolicyInfo {
  /** Policy name, e.g. "ask", "read-only", "allow-all". */
  mode: string;
  allowTools: string[];
  denyTools: string[];
}

/**
 * Interactive approvals waiting for a client. The first `respond` for a
 * request wins; later ones return false. Provided by approval plugins that
 * forward requests to clients.
 */
export interface ApprovalInbox {
  pending(sessionId: SessionId): ApprovalRequest[];
  respond(sessionId: SessionId, requestId: RequestId, response: ApprovalResponse): boolean;
}
