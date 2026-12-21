import { asCallId, asRequestId, asSessionId, isHarnessError, type ApprovalRequest } from '@unagent/contracts';
import { describe, expect, it } from 'vitest';
import { createClientApprovals, policyDecision, resolveApprovalConfig, type ApprovalClientConfig } from '../src/index.ts';

const s1 = asSessionId('s1');
const request = (id: string, options: { readOnly?: boolean; tool?: string } = {}): ApprovalRequest => ({
  requestId: asRequestId(id), sessionId: s1, callId: asCallId('c'), toolName: options.tool ?? 'shell', args: {},
  annotations: { readOnly: options.readOnly ?? false }, risk: options.readOnly === true ? 'low' : 'high', expiresAt: 0,
});
const config = (overrides: Partial<ApprovalClientConfig> = {}): ApprovalClientConfig => ({ mode: 'ask', allowTools: [], denyTools: [], allowCriticalRemoval: false, ...overrides });

describe('approval-client', () => {
  it('lets only the first responder decide', async () => {
    const { approver, inbox } = createClientApprovals(config());
    const decision = approver.request(request('r1'), new AbortController().signal);
    expect(inbox.pending(s1)).toHaveLength(1);
    expect(inbox.respond(s1, asRequestId('r1'), { decision: 'deny', scope: 'once', by: 'a' })).toBe(true);
    expect(inbox.respond(s1, asRequestId('r1'), { decision: 'allow', scope: 'once', by: 'b' })).toBe(false);
    expect(await decision).toMatchObject({ decision: 'deny', by: 'a' });
  });

  it('withdraws a request when the kernel aborts it', async () => {
    const { approver, inbox } = createClientApprovals(config());
    const controller = new AbortController();
    const decision = approver.request(request('r1'), controller.signal);
    controller.abort();
    await expect(decision).rejects.toThrow('withdrawn');
    expect(inbox.pending(s1)).toEqual([]);
  });

  it('applies the mode: ask, read-only and allow-all', () => {
    expect(policyDecision(config({ mode: 'ask' }), request('r', { readOnly: true }))).toBeNull();
    expect(policyDecision(config({ mode: 'read-only' }), request('r', { readOnly: true }))).toMatchObject({ decision: 'allow', by: 'approval-client:read-only' });
    expect(policyDecision(config({ mode: 'read-only' }), request('r'))).toBeNull();
    expect(policyDecision(config({ mode: 'allow-all' }), request('r'))).toMatchObject({ decision: 'allow', by: 'approval-client:allow-all' });
  });

  it('lets denyTools win over allowTools and allow-all', () => {
    const policy = config({ mode: 'allow-all', allowTools: ['shell'], denyTools: ['shell'] });
    expect(policyDecision(policy, request('r'))).toMatchObject({ decision: 'deny', by: 'approval-client:deny-list' });
    expect(policyDecision(config({ allowTools: ['write_file'] }), request('r', { tool: 'write_file' }))).toMatchObject({ decision: 'allow', by: 'approval-client:allow-list' });
  });

  it('forces a prompt for safety guards even under allow-all and allow lists', () => {
    const guarded = { ...request('r'), guard: { kind: 'critical-removal' as const, reason: 'critical path' } };
    expect(policyDecision(config({ mode: 'allow-all' }), guarded)).toBeNull();
    expect(policyDecision(config({ mode: 'allow-all', allowTools: ['shell'] }), guarded)).toBeNull();
    expect(policyDecision(config({ mode: 'allow-all', allowCriticalRemoval: true }), guarded))
      .toMatchObject({ decision: 'allow', by: 'approval-client:allow-all' });
    expect(policyDecision(config({ mode: 'allow-all', denyTools: ['shell'] }), guarded))
      .toMatchObject({ decision: 'deny', by: 'approval-client:deny-list' });
  });

  it('never adds a second approval prompt for ask_human unless denied', () => {
    expect(policyDecision(config({ mode: 'ask' }), request('r', { tool: 'ask_human', readOnly: true })))
      .toMatchObject({ decision: 'allow', by: 'approval-client:interactive-tool' });
    expect(policyDecision(config({ mode: 'ask', denyTools: ['ask_human'] }), request('r', { tool: 'ask_human' })))
      .toMatchObject({ decision: 'deny', by: 'approval-client:deny-list' });
  });

  it('resolves config with defaults, the legacy autoAllow key and validation', () => {
    expect(resolveApprovalConfig(undefined)).toEqual(config({ mode: 'read-only' }));
    expect(resolveApprovalConfig({ autoAllow: 'none' })).toEqual(config({ mode: 'ask' }));
    expect(resolveApprovalConfig({ autoAllow: 'read-only' })).toEqual(config({ mode: 'read-only' }));
    expect(resolveApprovalConfig({ mode: 'allow-all', allowTools: ['a', 'a'] })).toEqual(config({ mode: 'allow-all', allowTools: ['a'] }));
    expect(resolveApprovalConfig({ allowCriticalRemoval: true })).toMatchObject({ allowCriticalRemoval: true });
    expect(resolveApprovalConfig({ sandbox: 'on', fsScope: 'workspace' })).toMatchObject({ sandbox: 'on', fsScope: 'workspace' });
    expect(() => resolveApprovalConfig({ sandbox: 'maybe' })).toSatisfy((run: () => unknown) => {
      try { run(); return false; } catch (error) { return isHarnessError(error, 'config_invalid'); }
    });
    for (const bad of [{ mode: 'everything' }, { allowTools: 'shell' }, { denyTools: [1] }, { allowCriticalRemoval: 'yes' }]) {
      expect(() => resolveApprovalConfig(bad)).toSatisfy((run: () => unknown) => {
        try {
          run();
          return false;
        } catch (error) {
          return isHarnessError(error, 'config_invalid');
        }
      });
    }
  });
});
