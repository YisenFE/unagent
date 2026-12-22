import { tokenize } from './text-utils.ts';
import type { MemoryEntry, SearchHit, SearchOptions } from './types.ts';

const FIELD_WEIGHTS = { title: 6, tags: 4, description: 3, body: 1, id: 2 } as const;

const entryFields = (entry: MemoryEntry): { text: string; weight: number }[] => [
  { text: entry.title, weight: FIELD_WEIGHTS.title },
  { text: entry.tags.join(' '), weight: FIELD_WEIGHTS.tags },
  { text: entry.description, weight: FIELD_WEIGHTS.description },
  { text: entry.body, weight: FIELD_WEIGHTS.body },
  { text: entry.id, weight: FIELD_WEIGHTS.id },
];

export const scoreEntry = (entry: MemoryEntry, query: string): SearchHit => {
  const queryTokens = tokenize(query);
  const raw = query.toLowerCase();
  let score = 0;
  const matches = new Set<string>();
  for (const field of entryFields(entry)) {
    const tokens = tokenize(field.text);
    const counts = new Map<string, number>();
    for (const token of tokens) counts.set(token, (counts.get(token) ?? 0) + 1);
    for (const queryToken of queryTokens) {
      const count = counts.get(queryToken) ?? 0;
      if (count > 0) {
        const saturation = count / (count + 1.2);
        score += field.weight * (0.4 + saturation);
        matches.add(queryToken);
      }
    }
    const lower = field.text.toLowerCase();
    if (raw.trim().length >= 2 && lower.includes(raw.trim())) score += field.weight * 2.5;
  }
  // Status and use only order entries that match; on their own they are not a match.
  if (score === 0) return { entry, score, matches: [] };
  if (entry.status === 'active') score += 0.2;
  if (entry.lastUsedAt) score += 0.1;
  score += Math.min(entry.useCount, 10) * 0.03;
  return { entry, score: Number(score.toFixed(4)), matches: [...matches] };
};

export const searchEntries = (entries: readonly MemoryEntry[], options: SearchOptions): SearchHit[] => {
  const filtered = entries.filter((entry) => {
    if (!options.includeArchived && entry.status !== 'active') return false;
    if (options.scope !== undefined && entry.scope !== options.scope) return false;
    if (options.projectKey !== undefined && entry.projectKey !== options.projectKey) return false;
    return true;
  });
  const limit = options.limit ?? 20;
  if (options.query.trim() === '') {
    return filtered
      .sort((a, b) => (b.updatedAt.localeCompare(a.updatedAt)))
      .slice(0, limit)
      .map((entry) => ({ entry, score: 0, matches: [] }));
  }
  return filtered
    .map((entry) => scoreEntry(entry, options.query))
    .filter((hit) => hit.score > 0)
    .sort((a, b) => b.score - a.score || b.entry.updatedAt.localeCompare(a.entry.updatedAt))
    .slice(0, limit);
};
