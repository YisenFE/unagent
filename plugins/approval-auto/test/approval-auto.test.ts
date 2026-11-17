import { asCallId, asRequestId, asSessionId, isHarnessError, type ApprovalRequest } from '@unagent/contracts';
import { describe, expect, it } from 'vitest';
import { approvalAuto } from '../src/index.ts';

const request = (readOnly: boolean): ApprovalRequest => ({
  requestId: asRequestId('r'), sessionId: asSessionId('s'), callId: asCallId('c'), toolName: 't', args: null,
  annotations: { readOnly }, risk: readOnly ? 'low' : 'high', expiresAt: 0,
});

const approverFor = (raw: unknown) => {
  let approver: { request: (r: ApprovalRequest, s: AbortSignal) => Promise<{ decision: string }> } | undefined;
  const ctx = { provide: (_key: string, impl: typeof approver) => (approver = impl) } as never;
  void approvalAuto.apply(ctx, approvalAuto.resolveConfig(raw));
  if (approver === undefined) throw new Error('approver not provided');
  return approver;
};

describe('approval-auto', () => {
  it('defaults to read-only', async () => {
    const approver = approverFor(undefined);
    expect((await approver.request(request(true), new AbortController().signal)).decision).toBe('allow');
    expect((await approver.request(request(false), new AbortController().signal)).decision).toBe('deny');
  });

  it('rejects unknown policies at load time', () => {
    expect(() => approvalAuto.resolveConfig({ policy: 'maybe' })).toThrow();
    try {
      approvalAuto.resolveConfig({ policy: 'maybe' });
    } catch (error) {
      expect(isHarnessError(error, 'config_invalid')).toBe(true);
    }
  });
});
