import type { SessionEvent } from '@unagent/contracts';
import { describe, expect, it } from 'vitest';
import { projectSnapshot } from '../src/index.ts';

const message = (text: string, reasoning?: string): SessionEvent =>
  ({
    seq: 1,
    at: 0,
    sessionId: 's1',
    type: 'model/message',
    turnId: 't1',
    step: 0,
    partial: false,
    message: { text, toolCalls: [], ...(reasoning === undefined ? {} : { reasoning }) },
  }) as unknown as SessionEvent;

describe('projectSnapshot narration', () => {
  it('uses visible assistant text when present', () => {
    const snapshot = projectSnapshot([message('正文说明', '推理说明')], 'idle');
    expect(snapshot.transcript).toEqual([
      { kind: 'assistant', text: '正文说明', partial: false, source: 'text' },
    ]);
  });

  it('falls back to reasoning for tool-call-only messages', () => {
    const snapshot = projectSnapshot([message('', '先读取渲染代码')], 'idle');
    expect(snapshot.transcript).toEqual([
      { kind: 'assistant', text: '先读取渲染代码', partial: false, source: 'reasoning' },
    ]);
  });

  it('omits messages with neither body text nor reasoning', () => {
    const snapshot = projectSnapshot([message('   ')], 'idle');
    expect(snapshot.transcript).toEqual([]);
  });
});
