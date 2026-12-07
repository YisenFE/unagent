import { describe, expect, it } from 'vitest';
import type { CallId, ExecContext, RequestId, SessionId, UserInputAnswer } from '@unagent/contracts';
import { askHumanTool, createUserInputClient, normalizeAskHumanRequest } from '../src/index.ts';

const ids = {
  requestId: 'ui-1' as RequestId,
  sessionId: 'session-1' as SessionId,
  callId: 'call-1' as CallId,
};

const context = (askHuman?: ExecContext['askHuman']): ExecContext => ({
  sessionId: ids.sessionId,
  turnId: 'turn-1' as never,
  callId: ids.callId,
  cwd: '/tmp',
  signal: new AbortController().signal,
  askHuman,
  fs: {} as ExecContext['fs'],
  shell: {} as ExecContext['shell'],
});

describe('normalizeAskHumanRequest', () => {
  it('normalizes string options and enables supplements by default', () => {
    expect(normalizeAskHumanRequest({ question: 'A or B?', options: ['A', { label: 'B', description: 'safe' }] })).toEqual({
      question: 'A or B?',
      options: [{ label: 'A' }, { label: 'B', description: 'safe' }],
      allowSupplement: true,
    });
  });

  it('rejects an empty question and a choice-free prompt without supplement', () => {
    expect(normalizeAskHumanRequest({ question: '  ' })).toHaveProperty('error');
    expect(normalizeAskHumanRequest({ question: 'q', options: [], allowSupplement: false })).toHaveProperty('error');
  });
});

describe('ask_human tool', () => {
  it('returns the selected answer to the model', async () => {
    const answer: UserInputAnswer = { text: 'Plan B', selectedIndex: 1, custom: false };
    const result = await askHumanTool.execute(
      { question: 'Which plan?', options: ['A', 'B'] },
      context(async (request) => {
        expect(request.options).toHaveLength(2);
        return answer;
      }),
    );
    expect(result).toMatchObject({ status: 'ok', output: { answer: 'Plan B', selectedIndex: 1, custom: false } });
  });

  it('returns a structured failed result when the user cancels', async () => {
    const result = await askHumanTool.execute(
      { question: 'Which plan?' },
      context(async () => null),
    );
    expect(result.status).toBe('error');
    if (result.status === 'error') expect(result.code).toBe('failed');
  });
});

describe('createUserInputClient', () => {
  it('matches a response to the waiting session request', async () => {
    const client = createUserInputClient();
    const request = {
      ...ids,
      question: 'question?',
      options: [{ label: 'A' }],
      allowSupplement: true,
    };
    const responsePromise = client.prompter.request(request, new AbortController().signal);

    expect(client.pending(ids.sessionId)).toHaveLength(1);
    expect(client.respond(ids.sessionId, ids.requestId, { outcome: 'cancelled', reason: 'user', by: 'tester' })).toBe(true);
    await expect(responsePromise).resolves.toMatchObject({ outcome: 'cancelled', by: 'tester' });
    expect(client.pending(ids.sessionId)).toHaveLength(0);
  });

  it('does not let another session answer the request', () => {
    const client = createUserInputClient();
    void client.prompter.request({
      ...ids,
      question: 'question?',
      options: [],
      allowSupplement: true,
    }, new AbortController().signal);

    expect(client.respond('other' as SessionId, ids.requestId, { outcome: 'cancelled', by: 'tester' })).toBe(false);
  });
});
