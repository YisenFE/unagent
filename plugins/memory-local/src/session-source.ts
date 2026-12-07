import { asSessionId, type SessionStore, type SessionSummary } from '@unagent/contracts';

export interface SessionCandidateOptions {
  maxAgeDays: number;
  minIdleHours: number;
  limit: number;
  now?: number;
}

export const isEligibleSummary = (summary: SessionSummary, options: SessionCandidateOptions): boolean => {
  const now = options.now ?? Date.now();
  const ageMs = now - Math.max(summary.createdAt, summary.updatedAt);
  const idleMs = now - summary.updatedAt;
  return ageMs <= options.maxAgeDays * 86_400_000
    && idleMs >= options.minIdleHours * 3_600_000;
};

export const eligibleSummaries = async (store: SessionStore, options: SessionCandidateOptions): Promise<SessionSummary[]> => {
  const summaries = await store.summaries();
  return summaries
    .filter((summary) => isEligibleSummary(summary, options))
    .sort((a, b) => a.updatedAt - b.updatedAt)
    .slice(0, options.limit);
};

export const recentSummaries = async (store: SessionStore, count: number): Promise<SessionSummary[]> => {
  const summaries = await store.summaries();
  return summaries.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, Math.max(1, count));
};

export const loadEvents = async (store: SessionStore, sessionId: string) => {
  const handle = await store.open(asSessionId(sessionId));
  try {
    const loaded = await handle.load();
    return loaded.events;
  } finally {
    await handle.close();
  }
};
