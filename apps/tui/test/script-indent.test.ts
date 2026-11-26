import { asCallId, asSessionId, type SessionEvent } from '@unagent/contracts';
import { describe, expect, it } from 'vitest';
import { renderEvent } from '../src/index.ts';
import { createStyle } from '../src/style.ts';

const style = createStyle(false);
const at = { seq: 1, at: 0, sessionId: asSessionId('s-indent') };
const requested = (callId: string, name: string, parent?: string): SessionEvent =>
  ({ ...at, type: 'tool/requested', turnId: 't', callId: asCallId(callId), name, args: {}, ...(parent === undefined ? {} : { parent: asCallId(parent) }) }) as SessionEvent;
const result = (callId: string): SessionEvent => ({ ...at, type: 'tool/result', callId: asCallId(callId), result: { status: 'ok', output: 'x' } }) as SessionEvent;

describe('calls made by run_script', () => {
  it('are indented under the script, with their results', () => {
    expect(renderEvent(requested('s1', 'run_script'), false, style)).toMatch(/^⏺ run_script/);
    expect(renderEvent(requested('c1', 'grep', 's1'), false, style)).toMatch(/^ {4}│ ⏺ grep/);
    expect(renderEvent(result('c1'), false, style)).toMatch(/^ {4}│ /);
    expect(renderEvent(result('s1'), false, style)).not.toMatch(/^ {4}│/);
  });

  it('marks a workflow prompt', () => {
    const input = { ...at, type: 'input/accepted', inputId: 'i1', text: 'review docs', source: 'local', mode: 'workflow' } as SessionEvent;
    expect(renderEvent(input, false, style)).toContain('[workflow]');
  });
});
