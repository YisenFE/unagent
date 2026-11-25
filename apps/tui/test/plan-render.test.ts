import { asCallId, asSessionId, type SessionEvent } from '@unagent/contracts';
import { describe, expect, it } from 'vitest';
import { renderEvent } from '../src/index.ts';
import { createStyle } from '../src/style.ts';

const style = createStyle(false);
const result = (output: unknown): SessionEvent =>
  ({ seq: 1, at: 0, sessionId: asSessionId('s'), type: 'tool/result', callId: asCallId('c'), result: { status: 'ok', output } }) as SessionEvent;

describe('plan results in the transcript', () => {
  it('renders an update_plan result as a checklist', () => {
    const shown = renderEvent(result({ plan: [{ step: 'read', status: 'completed' }, { step: 'fix', status: 'in_progress' }, { step: 'test', status: 'pending' }], summary: '1/3 done' }), false, style);
    expect(shown).toContain('plan 1/3 done');
    expect(shown).toContain('☑ read');
    expect(shown).toContain('◐ fix');
    expect(shown).toContain('☐ test');
  });

  it('keeps the one-line preview for other results', () => {
    expect(renderEvent(result({ plan: 'not a list' }), false, style)).toContain('ok');
    expect(renderEvent(result({ plan: 'not a list' }), false, style)).not.toContain('☐');
  });
});
