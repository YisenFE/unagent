import { HarnessError, type ApprovalScope, type InputId, type RequestId, type SessionId } from '@unagent/contracts';
import type { Scope } from '../host/scope.ts';
import type { SessionManager } from '../session/manager.ts';
import type { Session } from '../session/session.ts';

export type Grant = 'session.read' | 'session.command' | 'session.approve' | 'device.create';
export const ALL_GRANTS: readonly Grant[] = ['session.read', 'session.command', 'session.approve', 'device.create'];

export interface Principal {
  id: string;
  grants: ReadonlySet<Grant>;
}

/** Same-user local client (the unix socket is 0600), holding every grant. */
export const localPrincipal = (id: string): Principal => ({ id, grants: new Set(ALL_GRANTS) });

/** Single entry point for commands from any client; checks grants before acting. */
export class CommandBus {
  private readonly sessions: SessionManager;
  private readonly profile: Scope;

  constructor(sessions: SessionManager, profile: Scope) {
    this.sessions = sessions;
    this.profile = profile;
  }

  create(principal: Principal, cwd: string): Promise<Session> {
    this.require(principal, 'device.create');
    return this.sessions.create({ cwd });
  }

  read(principal: Principal, sessionId: SessionId): Session {
    this.require(principal, 'session.read');
    return this.sessions.require(sessionId);
  }

  /** Loads (and recovers) a stored session, or returns the live one. */
  async resume(principal: Principal, sessionId: SessionId): Promise<Session> {
    this.require(principal, 'session.read');
    return (await this.sessions.resume(sessionId)).session;
  }

  submit(principal: Principal, sessionId: SessionId, text: string): Promise<InputId> {
    this.require(principal, 'session.command');
    return this.sessions.require(sessionId).submit(text, 'local');
  }

  interrupt(principal: Principal, sessionId: SessionId): boolean {
    this.require(principal, 'session.command');
    return this.sessions.require(sessionId).interrupt();
  }

  /** First responder wins; a late or unknown response is rejected with approval_not_pending. */
  approve(principal: Principal, sessionId: SessionId, requestId: RequestId, decision: 'allow' | 'deny', scope: ApprovalScope): void {
    this.require(principal, 'session.approve');
    this.sessions.require(sessionId);
    const inbox = this.profile.tryGet('approvalInbox');
    if (inbox === undefined || !inbox.respond(sessionId, requestId, { decision, scope, by: principal.id })) {
      throw new HarnessError('approval_not_pending', `approval ${requestId} is not pending`);
    }
  }

  private require(principal: Principal, grant: Grant): void {
    if (!principal.grants.has(grant)) throw new HarnessError('unauthorized', `${principal.id} lacks ${grant}`);
  }
}
