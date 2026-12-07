import type { AskHumanRequest, UserInputAnswer, UserInputPrompter, UserInputResponse } from '@unagent/contracts';
import type { CallId, SessionId } from '@unagent/contracts';
import { newUserInputRequestId } from '../ids.ts';
import type { EventLog } from '../log/event-log.ts';

interface RequestUserInputInput {
  log: EventLog;
  sessionId: SessionId;
  callId: CallId;
  request: AskHumanRequest;
  prompter: UserInputPrompter | undefined;
  signal: AbortSignal;
}

const interruptedResponse: UserInputResponse = { outcome: 'cancelled', reason: 'interrupted', by: 'kernel:interrupt' };

/**
 * Logs an interactive question, waits for the client answer, and logs the
 * resolution. A missing prompter, cancellation or turn interruption returns
 * null so the tool can explain that no answer was received.
 */
export const requestUserInput = async (input: RequestUserInputInput): Promise<UserInputAnswer | null> => {
  const requestId = newUserInputRequestId();
  const { log, callId, request } = input;
  await log.append({ type: 'user-input/requested', requestId, callId, ...request });

  if (input.prompter === undefined) {
    const response: UserInputResponse = { outcome: 'cancelled', reason: 'unavailable', by: 'kernel:no-user-input' };
    await log.append({ type: 'user-input/resolved', requestId, callId, ...response });
    return null;
  }

  let response: UserInputResponse;
  try {
    response = await input.prompter.request({ ...request, requestId, callId, sessionId: input.sessionId }, input.signal);
  } catch {
    response = interruptedResponse;
  }
  if (input.signal.aborted && response.outcome === 'answered') response = interruptedResponse;

  await log.append({ type: 'user-input/resolved', requestId, callId, ...response }).catch(() => undefined);
  return response.outcome === 'answered' ? response.answer : null;
};
