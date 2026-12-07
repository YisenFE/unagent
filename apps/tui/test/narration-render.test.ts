import type { SessionEvent } from '@unagent/contracts';
import { describe, expect, it } from 'vitest';
import { renderEvent, reasoningNarration } from '../src/index.ts';
import { createStyle } from '../src/style.ts';

const style = createStyle(false);

const messageEvent = (text: string, reasoning?: string): SessionEvent =>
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

describe('assistant narration priority', () => {
  it('renders body text and does not duplicate reasoning on replay', () => {
    const shown = renderEvent(messageEvent('我来修复 TUI。', '内部推理'), false, style);
    expect(shown).toContain('我来修复 TUI。');
    expect(shown).not.toContain('内部推理');
  });

  it('renders reasoning as markdown body when text is empty', () => {
    const shown = renderEvent(messageEvent('', '先检查 **事件链路**。'), false, style);
    expect(shown).toContain('先检查 事件链路。');
    expect(shown).not.toContain('**');
  });

  it('renders nothing when both text and reasoning are blank', () => {
    expect(renderEvent(messageEvent('   ', '  '), false, style)).toBeNull();
  });

  it('uses the latest actionable reasoning line instead of the whole monologue', () => {
    const reasoning = [
      'Long analysis of many files and tradeoffs.',
      'Another paragraph that should not become the status.',
      'Now let me inspect the renderer.',
    ].join('\n');
    expect(reasoningNarration(reasoning)).toBe('Now let me inspect the renderer.');
    const shown = renderEvent(messageEvent('', reasoning), false, style);
    expect(shown).toContain('Now let me inspect the renderer.');
    expect(shown).not.toContain('Long analysis');
  });

  it('splits English sentences and skips a short filler ending', () => {
    const reasoning = 'Need the renderer. We should inspect app.ts now. Do it.';
    expect(reasoningNarration(reasoning)).toBe('We should inspect app.ts now.');
  });
});
