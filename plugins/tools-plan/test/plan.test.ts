import { asCallId, asSessionId, asTurnId, type ExecContext } from '@unagent/contracts';
import { describe, expect, it } from 'vitest';
import { renderPlan, updatePlanTool } from '../src/index.ts';

const ctx = {
  sessionId: asSessionId('s'), turnId: asTurnId('t'), callId: asCallId('c'), cwd: '/w', signal: new AbortController().signal,
} as unknown as ExecContext;

describe('update_plan', () => {
  it('returns the plan with a summary', async () => {
    const plan = [{ step: 'read the code', status: 'completed' }, { step: 'write the fix', status: 'in_progress' }, { step: 'run tests', status: 'pending' }];
    expect(await updatePlanTool.execute({ plan, explanation: 'found the bug' }, ctx)).toEqual({
      status: 'ok', output: { plan, explanation: 'found the bug', summary: '1/3 done' },
    });
  });

  it('refuses more than one step in progress', async () => {
    const plan = [{ step: 'a', status: 'in_progress' }, { step: 'b', status: 'in_progress' }];
    expect(await updatePlanTool.execute({ plan }, ctx)).toMatchObject({ status: 'error', message: expect.stringContaining('at most one') });
  });

  it('renders a checklist', () => {
    expect(renderPlan([{ step: 'a', status: 'completed' }, { step: 'b', status: 'in_progress' }, { step: 'c', status: 'pending' }])).toBe('[x] a\n[~] b\n[ ] c');
  });
});
