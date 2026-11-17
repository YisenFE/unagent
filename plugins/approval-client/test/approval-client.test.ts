import { asCallId, asRequestId, asSessionId, type ApprovalRequest } from '@unagent/contracts';
import { describe, expect, it } from 'vitest';
import { createClientApprovals } from '../src/index.ts';

const s1 = asSessionId('s1');
const request = (id: string, readOnly = false): ApprovalRequest => ({
  requestId: asRequestId(id), sessionId: s1, callId: asCallId('c'), toolName: 'shell', args: {}, annotations: { readOnly }, risk: 'high', expiresAt: 0,
});

describe('approval-client', () => {
  it('lets only the first responder decide', async () => {
    const { approver, inbox } = createClientApprovals({ autoAllow: 'none' });
    const decision = approver.request(request('r1'), new AbortController().signal);
    expect(inbox.pending(s1)).toHaveLength(1);
    expect(inbox.respond(s1, asRequestId('r1'), { decision: 'deny', scope: 'once', by: 'a' })).toBe(true);
    expect(inbox.respond(s1, asRequestId('r1'), { decision: 'allow', scope: 'once', by: 'b' })).toBe(false);
    expect(await decision).toMatchObject({ decision: 'deny', by: 'a' });
  });

  it('withdraws a request when the kernel aborts it', async () => {
    const { approver, inbox } = createClientApprovals({ autoAllow: 'none' });
    const controller = new AbortController();
    const decision = approver.request(request('r1'), controller.signal);
    controller.abort();
    await expect(decision).rejects.toThrow('withdrawn');
    expect(inbox.pending(s1)).toEqual([]);
  });

  it('auto-allows read-only tools by default policy', async () => {
    const { approver } = createClientApprovals({ autoAllow: 'read-only' });
    expect(await approver.request(request('r1', true), new AbortController().signal)).toMatchObject({ decision: 'allow' });
  });
});
