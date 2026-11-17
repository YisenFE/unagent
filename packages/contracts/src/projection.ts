import type { JsonValue, RequestId } from './ids.ts';

export type SessionView = 'idle' | 'running';

export type TranscriptItem =
  | { kind: 'user'; text: string }
  | { kind: 'assistant'; text: string; partial: boolean }
  | { kind: 'tool'; callId: string; name: string; status: 'pending' | 'ok' | 'error'; summary: string }
  | { kind: 'turn'; outcome: 'completed' | 'interrupted' | 'failed'; detail: string };

/** Compact client view projected from the log; replaces a long event replay. */
export interface SessionSnapshot {
  lastSeq: number;
  state: SessionView;
  transcript: TranscriptItem[];
  pendingApprovals: { requestId: RequestId; name: string; args: JsonValue }[];
}
