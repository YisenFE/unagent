import { randomUUID } from 'node:crypto';
import { asCallId, asInputId, asRequestId, asSessionId, asTurnId, type CallId, type InputId, type RequestId, type SessionId, type TurnId } from '@unagent/contracts';

export const newSessionId = (): SessionId => asSessionId(randomUUID());
export const newTurnId = (): TurnId => asTurnId(`turn_${randomUUID()}`);
export const newInputId = (): InputId => asInputId(`in_${randomUUID()}`);
export const newRequestId = (): RequestId => asRequestId(`apr_${randomUUID()}`);
export const newUserInputRequestId = (): RequestId => asRequestId(`ui_${randomUUID()}`);
export const newCallId = (): CallId => asCallId(`call_${randomUUID()}`);
