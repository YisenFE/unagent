import { redactSecrets } from './text-utils.ts';
import { isObject, type EntryDraft, type MemoryEntry, type ProposalDraft, type ProposalType } from './types.ts';

export const rankEntries = (entries: readonly MemoryEntry[]): MemoryEntry[] => {
  const now = Date.now();
  return [...entries].sort((a, b) => {
    const score = (entry: MemoryEntry): number => {
      const used = Date.parse(entry.lastUsedAt ?? entry.updatedAt);
      const ageDays = Number.isFinite(used) ? (now - used) / 86_400_000 : 365;
      return entry.useCount * 12 + entry.confidence * 8 - Math.min(ageDays, 180) * 0.2;
    };
    return score(b) - score(a);
  });
};

export const asEntryDraft = (
  value: unknown,
  fallbackProjectKey?: string,
  forceScope?: EntryDraft['scope'],
): EntryDraft | null => {
  if (!isObject(value) || typeof value.title !== 'string' || typeof value.body !== 'string') return null;
  const scope = forceScope ?? (value.scope === 'project' ? 'project' : 'user');
  const projectKey = scope === 'project'
    ? (forceScope === 'project' ? fallbackProjectKey : (typeof value.projectKey === 'string' ? value.projectKey : fallbackProjectKey))
    : undefined;
  const tags = Array.isArray(value.tags) ? value.tags.filter((tag): tag is string => typeof tag === 'string') : [];
  return {
    scope,
    ...(scope === 'project' && projectKey ? { projectKey } : {}),
    title: value.title,
    body: value.body,
    ...(typeof value.description === 'string' ? { description: value.description } : {}),
    tags,
    ...(typeof value.confidence === 'number' ? { confidence: value.confidence } : {}),
  };
};

const proposalTypeFrom = (value: unknown): ProposalType | null => {
  return value === 'create' || value === 'merge' || value === 'supersede' || value === 'forget' ? value : null;
};

const hasValidPayload = (type: ProposalType, entry: EntryDraft | null | undefined, targetId: unknown): boolean => {
  if ((type === 'create' || type === 'merge' || type === 'supersede') && !entry) return false;
  if ((type === 'merge' || type === 'supersede' || type === 'forget') && typeof targetId !== 'string') return false;
  return true;
};

const draftFromItem = (item: unknown, projectKey?: string, forceScope?: EntryDraft['scope']): ProposalDraft | null => {
  if (!isObject(item) || typeof item.title !== 'string') return null;
  const type = proposalTypeFrom(item.type);
  if (!type) return null;
  const entry = item.entry === undefined ? undefined : asEntryDraft(item.entry, projectKey, forceScope);
  if (!hasValidPayload(type, entry, item.targetId)) return null;
  return {
    type,
    title: item.title,
    ...(typeof item.reason === 'string' ? { reason: item.reason } : {}),
    ...(entry ? { entry } : {}),
    ...(typeof item.targetId === 'string' ? { targetId: item.targetId } : {}),
  };
};

export const proposalDraftsFromJson = (
  value: unknown,
  projectKey?: string,
  forceScope?: EntryDraft['scope'],
): ProposalDraft[] => {
  if (!isObject(value) || !Array.isArray(value.proposals)) return [];
  return value.proposals
    .map((item) => draftFromItem(item, projectKey, forceScope))
    .filter((draft): draft is ProposalDraft => draft !== null);
};

const redactEntryDraft = (draft: EntryDraft, redact: (text: string) => string): EntryDraft => ({
  ...draft,
  title: redact(draft.title),
  body: redact(draft.body),
  ...(draft.description === undefined ? {} : { description: redact(draft.description) }),
  ...(draft.tags === undefined ? {} : { tags: draft.tags.map(redact) }),
});

export const redactProposalDraft = (draft: ProposalDraft, redact: (text: string) => string = redactSecrets): ProposalDraft => ({
  ...draft,
  title: redact(draft.title),
  ...(draft.reason === undefined ? {} : { reason: redact(draft.reason) }),
  ...(draft.entry === undefined ? {} : { entry: redactEntryDraft(draft.entry, redact) }),
});
