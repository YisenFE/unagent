import type {
  PendingUserInput,
  RequestId,
  SessionId,
  UserInputInbox,
  UserInputPrompter,
  UserInputResponse,
} from '@unagent/contracts';

type WaitingRequest = PendingUserInput & { sessionId: SessionId };

interface Waiting {
  request: WaitingRequest;
  resolve(response: UserInputResponse): void;
}

export interface UserInputClient extends UserInputInbox {
  prompter: UserInputPrompter;
}

/** In-memory waiting questions. The event log owns replay; this only bridges a live client response. */
export const createUserInputClient = (): UserInputClient => {
  const waiting = new Map<RequestId, Waiting>();

  const prompter: UserInputPrompter = {
    request(request, signal) {
      return new Promise<UserInputResponse>((resolve, reject) => {
        waiting.set(request.requestId, { request, resolve });
        signal.addEventListener('abort', () => {
          waiting.delete(request.requestId);
          reject(new Error('user input request withdrawn'));
        }, { once: true });
      });
    },
  };

  const inbox: UserInputInbox = {
    pending: (sessionId) => [...waiting.values()]
      .map((entry) => entry.request)
      .filter((request) => request.sessionId === sessionId),
    respond(sessionId, requestId, response) {
      const entry = waiting.get(requestId);
      if (entry === undefined || entry.request.sessionId !== sessionId) return false;
      waiting.delete(requestId);
      entry.resolve(response);
      return true;
    },
  };

  return { ...inbox, prompter };
};
