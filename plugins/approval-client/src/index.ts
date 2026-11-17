import {
  configEnum,
  configObject,
  definePlugin,
  type ApprovalInbox,
  type ApprovalRequest,
  type ApprovalResponse,
  type Approver,
} from '@unagent/contracts';

export interface ApprovalClientConfig {
  /** `read-only` answers readOnly tools without asking; `none` asks for every call. */
  autoAllow: 'read-only' | 'none';
}

interface Waiting {
  request: ApprovalRequest;
  resolve: (response: ApprovalResponse) => void;
}

/** Approver whose decisions come from clients through the ApprovalInbox. */
export const createClientApprovals = (config: ApprovalClientConfig): { approver: Approver; inbox: ApprovalInbox } => {
  const waiting = new Map<string, Waiting>();
  const approver: Approver = {
    request(request, signal) {
      if (config.autoAllow === 'read-only' && request.annotations.readOnly === true) {
        return Promise.resolve({ decision: 'allow', scope: 'once', by: 'approval-client:read-only' });
      }
      return new Promise((resolve, reject) => {
        waiting.set(request.requestId, { request, resolve });
        signal.addEventListener('abort', () => {
          waiting.delete(request.requestId);
          reject(new Error('approval request withdrawn'));
        }, { once: true });
      });
    },
  };
  const inbox: ApprovalInbox = {
    pending: (sessionId) => [...waiting.values()].filter((entry) => entry.request.sessionId === sessionId).map((entry) => entry.request),
    respond(sessionId, requestId, response) {
      const entry = waiting.get(requestId);
      if (entry === undefined || entry.request.sessionId !== sessionId) return false;
      waiting.delete(requestId);
      entry.resolve(response);
      return true;
    },
  };
  return { approver, inbox };
};

export const approvalClient = definePlugin<ApprovalClientConfig>({
  name: 'approval-client',
  provides: ['approver', 'approvalInbox'],
  resolveConfig(raw) {
    const config = configObject('approval-client', raw);
    return { autoAllow: configEnum('approval-client', config, 'autoAllow', ['read-only', 'none'], 'read-only') };
  },
  apply(ctx, config) {
    const { approver, inbox } = createClientApprovals(config);
    ctx.provide('approver', approver);
    ctx.provide('approvalInbox', inbox);
  },
});
