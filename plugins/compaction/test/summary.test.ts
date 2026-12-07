import { describe, expect, it } from 'vitest';
import { buildSummaryRequest, SUMMARY_REQUEST } from '../src/summary.ts';

describe('buildSummaryRequest', () => {
  it('ends with an explicit user summarization turn', () => {
    const messages = [
      { role: 'user' as const, content: 'please investigate' },
      { role: 'assistant' as const, content: 'done', toolCalls: [] },
    ];

    const request = buildSummaryRequest(messages);

    expect(request.messages.at(-1)).toEqual({ role: 'user', content: SUMMARY_REQUEST });
    // The appended instruction belongs to the request, not the planner's source history.
    expect(messages).toHaveLength(2);
    expect(request.messages).toHaveLength(3);
  });
});
