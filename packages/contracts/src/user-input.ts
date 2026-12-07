import type { CallId, RequestId, SessionId } from './ids.ts';

/** One selectable answer. A short label is required; description explains the trade-off. */
export interface UserInputOption {
  label: string;
  description?: string;
}

/** Model-provided prompt for asking the user. */
export interface AskHumanRequest {
  question: string;
  /** Optional short heading, similar to Codex's header field. */
  header?: string;
  options: UserInputOption[];
  /** Client appends a free-text "supplement" row when true. */
  allowSupplement: boolean;
}

/** A pending request projected from a user-input/requested event. */
export type PendingUserInput = AskHumanRequest & {
  requestId: RequestId;
  callId: CallId;
};

/** The answer returned to the model. `custom` marks the supplementary free-text row. */
export interface UserInputAnswer {
  text: string;
  selectedIndex: number | null;
  custom: boolean;
}

/** A client's decision before the command bus records who sent it. */
export type UserInputDecision =
  | { outcome: 'answered'; answer: UserInputAnswer }
  | { outcome: 'cancelled'; reason?: 'user' | 'interrupted' | 'resumed' | 'unavailable' };

/** A client's response. The command bus fills `by` from the authenticated principal. */
export type UserInputResponse = UserInputDecision & { by: string };

/** Server-side port that waits for an interactive client answer. */
export interface UserInputPrompter {
  request(request: PendingUserInput & { sessionId: SessionId }, signal: AbortSignal): Promise<UserInputResponse>;
}

/** Interactive user-input requests waiting for a client. First response wins. */
export interface UserInputInbox {
  pending(sessionId: SessionId): (PendingUserInput & { sessionId: SessionId })[];
  respond(sessionId: SessionId, requestId: RequestId, response: UserInputResponse): boolean;
}
