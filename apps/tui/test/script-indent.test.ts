import { asCallId, asSessionId, type SessionEvent } from '@unagent/contracts';
import { describe, expect, it } from 'vitest';
import { renderEvent } from '../src/index.ts';
import { NO_WRAP, wrap } from '../src/layout.ts';
import { displayWidth } from '../src/text.ts';
import { createStyle } from '../src/style.ts';

const style = createStyle(false);
const at = { seq: 1, at: 0, sessionId: asSessionId('s-indent') };
const requested = (callId: string, name: string, parent?: string): SessionEvent =>
  ({ ...at, type: 'tool/requested', turnId: 't', callId: asCallId(callId), name, args: {}, ...(parent === undefined ? {} : { parent: asCallId(parent) }) }) as SessionEvent;
const result = (callId: string): SessionEvent => ({ ...at, type: 'tool/result', callId: asCallId(callId), result: { status: 'ok', output: 'x' } }) as SessionEvent;

describe('calls made by run_script', () => {
  it('are indented under the script, with their results', () => {
    const shown = (event: SessionEvent): string => (renderEvent(event, false, style) ?? '').split(NO_WRAP).join('');
    expect(shown(requested('s1', 'run_script'))).toMatch(/^⏺ run_script/);
    expect(shown(requested('c1', 'grep', 's1'))).toMatch(/^ {4}│ ⏺ grep/);
    expect(shown(result('c1'))).toMatch(/^ {4}│ {3}⎿ grep ok/);
    expect(shown(result('s1'))).not.toMatch(/^ {4}│/);
  });

  it('cuts tool lines at the terminal width instead of wrapping them', () => {
    const long = { ...at, type: 'tool/result', callId: asCallId('c1'), result: { status: 'ok', output: 'x'.repeat(300) } } as SessionEvent;
    renderEvent(requested('c1', 'grep', 's1'), false, style);
    const rows = wrap(renderEvent(long, false, style) ?? '', 60);
    expect(rows).toHaveLength(1);
    expect(displayWidth(rows[0] ?? '')).toBeLessThanOrEqual(60);
  });

  it('marks a workflow prompt', () => {
    const input = { ...at, type: 'input/accepted', inputId: 'i1', text: 'review docs', source: 'local', mode: 'workflow' } as SessionEvent;
    expect(renderEvent(input, false, style)).toContain('[workflow]');
  });
});
