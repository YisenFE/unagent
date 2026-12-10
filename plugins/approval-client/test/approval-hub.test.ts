import { asCallId, asRequestId, asSessionId, type ApprovalRequest } from '@unagent/contracts';
import { describe, expect, it } from 'vitest';
import { createApprovalHub, type ApprovalClientConfig } from '../src/index.ts';

const sessionId = asSessionId('hub-session');

const config = (overrides: Partial<ApprovalClientConfig> = {}): ApprovalClientConfig => ({
  mode: 'ask',
  allowTools: [],
  denyTools: [],
  ...overrides,
});

const makeRequest = (
  id: string,
  toolName: string,
  options: { session?: ApprovalRequest['session'] } = {},
): ApprovalRequest => ({
  requestId: asRequestId(id),
  sessionId,
  callId: asCallId(`call-${id}`),
  toolName,
  args: {},
  annotations: { readOnly: false },
  risk: 'high',
  expiresAt: Date.now() + 60_000,
  ...options,
});

const flushMicrotasks = async (count = 2): Promise<void> => {
  for (let index = 0; index < count; index += 1) {
    await Promise.resolve();
  }
};

describe('createApprovalHub', () => {
  it('keeps policy decisions independent while sharing the inbox', async () => {
    const hub = createApprovalHub();
    const rootApprover = hub.approverFor(config({ allowTools: ['echo'] }));
    const freshApprover = hub.approverFor(config());

    await expect(rootApprover.request(makeRequest('root-echo', 'echo'), new AbortController().signal))
      .resolves.toMatchObject({ decision: 'allow', by: 'approval-client:allow-list' });

    const freshController = new AbortController();
    const freshDecision = freshApprover.request(makeRequest('fresh-echo', 'echo'), freshController.signal);
    await flushMicrotasks();

    const pending = hub.inbox.pending(sessionId);
    expect(pending).toHaveLength(1);
    expect(pending[0]?.requestId).toBe(asRequestId('fresh-echo'));
    expect(pending[0]?.toolName).toBe('echo');

    freshController.abort();
    await expect(freshDecision).rejects.toThrow('approval request withdrawn');
    expect(hub.inbox.pending(sessionId)).toEqual([]);
  });

  it('routes a fresh session approver response through the shared inbox', async () => {
    const hub = createApprovalHub();
    const freshApprover = hub.approverFor(config());
    const controller = new AbortController();
    const decision = freshApprover.request(makeRequest('session-echo', 'echo'), controller.signal);

    await flushMicrotasks();
    expect(hub.inbox.pending(sessionId)).toMatchObject([
      { requestId: asRequestId('session-echo'), sessionId, toolName: 'echo' },
    ]);

    const responded = hub.inbox.respond(sessionId, asRequestId('session-echo'), {
      decision: 'allow',
      scope: 'session',
      by: 'tester',
    });

    expect(responded).toBe(true);
    await expect(decision).resolves.toEqual({ decision: 'allow', scope: 'session', by: 'tester' });
    expect(hub.inbox.pending(sessionId)).toEqual([]);
  });

  it('uses the fresh session config for replacement security decisions', async () => {
    const hub = createApprovalHub();
    const rootApprover = hub.approverFor(config({ allowTools: ['echo'] }));
    const denyingApprover = hub.approverFor(config({ denyTools: ['echo'] }));
    const allowingNewToolApprover = hub.approverFor(config({ allowTools: ['newtool'] }));

    const echoWithSessionAllow = makeRequest('replacement-echo', 'echo', {
      session: { mode: 'ask', allowTools: ['echo'], denyTools: [] },
    });

    await expect(rootApprover.request(echoWithSessionAllow, new AbortController().signal))
      .resolves.toMatchObject({ decision: 'allow' });
    await expect(denyingApprover.request(echoWithSessionAllow, new AbortController().signal))
      .resolves.toMatchObject({ decision: 'deny' });

    await expect(allowingNewToolApprover.request(makeRequest('fresh-newtool', 'newtool'), new AbortController().signal))
      .resolves.toMatchObject({ decision: 'allow' });
  });

  it('makes denyTools win over allowTools in the same config', async () => {
    const hub = createApprovalHub();
    const approver = hub.approverFor(config({ allowTools: ['echo'], denyTools: ['echo'] }));

    await expect(approver.request(makeRequest('deny-wins-echo', 'echo'), new AbortController().signal))
      .resolves.toMatchObject({ decision: 'deny', by: 'approval-client:deny-list' });
  });

  it('returns defensive copies from describe and keeps decisions stable', async () => {
    const hub = createApprovalHub();
    const approver = hub.approverFor(config({ allowTools: ['echo'], denyTools: ['shell'] }));

    const described = approver.describe?.();
    expect(described).toEqual({ mode: 'ask', allowTools: ['echo'], denyTools: ['shell'] });
    if (described === undefined) {
      throw new Error('approver.describe is required');
    }

    described.allowTools.push('newtool');
    described.denyTools.push('echo');

    expect(approver.describe?.()).toEqual({
      mode: 'ask',
      allowTools: ['echo'],
      denyTools: ['shell'],
    });

    await expect(approver.request(makeRequest('describe-echo', 'echo'), new AbortController().signal))
      .resolves.toMatchObject({ decision: 'allow' });
    await expect(approver.request(makeRequest('describe-shell', 'shell'), new AbortController().signal))
      .resolves.toMatchObject({ decision: 'deny' });
  });

  it('removes an aborted pending request from the inbox and rejects', async () => {
    const hub = createApprovalHub();
    const approver = hub.approverFor(config());
    const controller = new AbortController();
    const decision = approver.request(makeRequest('abort-echo', 'echo'), controller.signal);

    await flushMicrotasks();
    expect(hub.inbox.pending(sessionId)).toHaveLength(1);

    controller.abort();

    await expect(decision).rejects.toBeInstanceOf(Error);
    await expect(decision).rejects.toThrow('approval request withdrawn');
    expect(hub.inbox.pending(sessionId)).toEqual([]);
  });
});
