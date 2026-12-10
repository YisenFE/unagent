import {
  asCallId,
  asRequestId,
  asSessionId,
  type ApprovalHub,
  type ApprovalPolicyConfig,
  type ApprovalRequest,
  type Approver,
} from '@unagent/contracts';
import { DEFAULT_SESSION_CONFIG, Scope, type SessionConfig } from '@unagent/kernel';
import { describe, expect, it, vi } from 'vitest';
import { provideApprovalSession } from '../src/session-services.ts';

const baseline: ApprovalPolicyConfig = {
  mode: 'ask',
  allowTools: ['read_file', 'grep'],
  denyTools: ['shell'],
};

const sessionConfig = (approvalBaseline: ApprovalPolicyConfig | null): SessionConfig => ({
  ...DEFAULT_SESSION_CONFIG,
  approvalBaseline,
});

const createHub = () => {
  const approverFor = vi.fn((config: ApprovalPolicyConfig): Approver => ({
    describe: () => ({
      mode: config.mode,
      allowTools: [...config.allowTools],
      denyTools: [...config.denyTools],
    }),
    request: async () => ({ decision: 'allow', scope: 'once', by: 'fake' }),
  }));
  const hub: ApprovalHub = { approverFor };
  return { approverFor, hub };
};

const approvalRequest: ApprovalRequest = {
  requestId: asRequestId('request-1'),
  sessionId: asSessionId('s1'),
  callId: asCallId('call-1'),
  toolName: 'read_file',
  args: { path: '/tmp/example.txt' },
  annotations: { readOnly: true },
  risk: 'low',
  expiresAt: Date.now() + 60_000,
};

describe('provideApprovalSession', () => {
  it('creates a session-local approver from the baseline without adding one to the root', () => {
    const { approverFor, hub } = createHub();
    const root = new Scope('root');
    root.provide('approvalHub', hub);
    const session = root.fork('s1');

    provideApprovalSession(session, sessionConfig(baseline));

    expect(session.ownsService('approver')).toBe(true);
    expect(root.ownsService('approver')).toBe(false);
    expect(root.tryGet('approver')).toBeUndefined();
    expect(approverFor).toHaveBeenCalledTimes(1);
    expect(approverFor).toHaveBeenCalledWith(baseline);

    const received = approverFor.mock.calls[0]?.[0];
    expect(received?.allowTools).toBe(baseline.allowTools);
    expect(received?.denyTools).toBe(baseline.denyTools);

    const approver = session.get('approver');
    expect(approver.describe?.()).toEqual({
      mode: 'ask',
      allowTools: ['read_file', 'grep'],
      denyTools: ['shell'],
    });
  });

  it('does not provide an approver when the baseline is null', () => {
    const { approverFor, hub } = createHub();
    const root = new Scope('root');
    root.provide('approvalHub', hub);
    const session = root.fork('s1');

    expect(() => provideApprovalSession(session, sessionConfig(null))).not.toThrow();

    expect(session.ownsService('approver')).toBe(false);
    expect(approverFor).not.toHaveBeenCalled();
  });

  it('keeps an approver already owned by the session', () => {
    const { approverFor, hub } = createHub();
    const root = new Scope('root');
    root.provide('approvalHub', hub);
    const session = root.fork('s1');
    const sentinel: Approver = {
      describe: () => ({ mode: 'sentinel', allowTools: [], denyTools: [] }),
      request: async () => ({ decision: 'deny', scope: 'session', by: 'sentinel' }),
    };
    session.provide('approver', sentinel);

    provideApprovalSession(session, sessionConfig(baseline));

    expect(session.ownsService('approver')).toBe(true);
    expect(session.get('approver')).toBe(sentinel);
    expect(session.get('approver').describe?.().mode).toBe('sentinel');
    expect(approverFor).not.toHaveBeenCalled();
  });

  it('does not throw or provide an approver when no approval hub exists', () => {
    const root = new Scope('root');
    const session = root.fork('s1');

    expect(() => provideApprovalSession(session, sessionConfig(baseline))).not.toThrow();

    expect(session.tryGet('approvalHub')).toBeUndefined();
    expect(session.ownsService('approver')).toBe(false);
    expect(root.ownsService('approver')).toBe(false);
  });

  it('uses the exact baseline arrays and keeps request behavior from the hub-produced approver', async () => {
    const { approverFor, hub } = createHub();
    const root = new Scope('root');
    root.provide('approvalHub', hub);
    const session = root.fork('s1');

    provideApprovalSession(session, sessionConfig(baseline));
    const approver = session.get('approver');
    const response = await approver.request(approvalRequest, new AbortController().signal);

    expect(response).toEqual({ decision: 'allow', scope: 'once', by: 'fake' });
    expect(approverFor).toHaveBeenCalledTimes(1);
    expect(approverFor.mock.calls[0]?.[0]).toBe(baseline);
    expect(approverFor.mock.calls[0]?.[0].allowTools).toEqual(['read_file', 'grep']);
    expect(approverFor.mock.calls[0]?.[0].denyTools).toEqual(['shell']);
  });
});
