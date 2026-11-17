import type { CallId, SessionEvent, TurnId } from '@unagent/contracts';

export interface OpenCall {
  callId: CallId;
  started: boolean;
}

/**
 * Tool calls the model issued in `turnId` that have no tool/result yet. Taken
 * from model/message so history stays paired even if tool/requested was lost.
 */
export const findOpenCalls = (events: readonly SessionEvent[], turnId: TurnId): OpenCall[] => {
  const issued: CallId[] = [];
  const started = new Set<CallId>();
  const done = new Set<CallId>();
  for (const event of events) {
    if (event.type === 'model/message' && event.turnId === turnId) issued.push(...event.message.toolCalls.map((call) => call.id));
    else if (event.type === 'tool/started') started.add(event.callId);
    else if (event.type === 'tool/result') done.add(event.callId);
  }
  return issued.filter((callId) => !done.has(callId)).map((callId) => ({ callId, started: started.has(callId) }));
};
