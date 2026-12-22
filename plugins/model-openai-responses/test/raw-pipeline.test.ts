import { deriveMessages, type SessionEvent } from '@unagent/contracts';
import { describe, expect, it } from 'vitest';
import { buildResponsesBody } from '../src/responses-messages.ts';
import { RESPONSES_PROVIDER } from '../src/reasoning.ts';

const MODEL = 'gpt-5-test';

describe('responses reasoning raw through the message pipeline', () => {
  it('persists message.raw on model/message and replays it after deriveMessages', () => {
    // Exactly the event shape the kernel appends from a single message.raw ModelEvent.
    const event = {
      type: 'model/message',
      turnId: 'turn_1' as never,
      step: 1,
      partial: false,
      message: {
        text: '',
        toolCalls: [{ id: 'call_1' as never, name: 'read_file', args: { path: 'a.ts' } }],
        raw: {
          provider: RESPONSES_PROVIDER,
          content: { model: MODEL, items: [{ id: 'rs_1', type: 'reasoning', encrypted_content: 'enc' }] },
        },
      },
    } as unknown as SessionEvent;

    const history = deriveMessages([event]);
    const assistant = history.find((message) => message.role === 'assistant');
    expect(assistant).toBeDefined();
    if (!assistant || assistant.role !== 'assistant') throw new Error('expected assistant message');
    expect(assistant.raw?.provider).toBe(RESPONSES_PROVIDER);

    const body = buildResponsesBody({ system: '', messages: history, tools: [] } as never, { model: MODEL });
    const input = body.input as Record<string, unknown>[];
    const reasoning = input.find((item) => item.type === 'reasoning');
    const call = input.find((item) => item.type === 'function_call');
    expect(reasoning).toMatchObject({ id: 'rs_1', encrypted_content: 'enc' });
    expect(input.indexOf(reasoning as Record<string, unknown>)).toBeLessThan(input.indexOf(call as Record<string, unknown>));
  });
});
