import type { ModelProvider } from '@unagent/contracts';
import { diffFromBaseline, writeBaseline, type BaselineDiff } from './baseline.ts';
import type { MemoryLocalConfig } from './config.ts';
import { proposalDraftsFromJson, rankEntries, redactProposalDraft } from './consolidation-drafts.ts';
import { generateSummaryTexts, type SummarySelection } from './consolidation-summaries.ts';
import type { EntryStore } from './entry-store.ts';
import type { JobStore } from './job-store.ts';
import { withFileLock } from './locks.ts';
import type { NoteStore } from './note-store.ts';
import type { ProposalStore } from './proposal-store.ts';
import { isRecordEligibleForConsolidation } from './quality.ts';
import type { RecordStore } from './record-store.ts';
import type { SafeFs } from './safe-fs.ts';
import type { ExtractionRecord, Proposal, ProposalDraft } from './types.ts';

export { proposalDraftsFromJson } from './consolidation-drafts.ts';

export type ConsolidateTarget =
  | { scope: 'all'; projectKey?: string; projectName?: string }
  | { scope: 'user' }
  | { scope: 'project'; projectKey: string; projectName?: string };

export interface ConsolidationDeps {
  fs: SafeFs;
  config: MemoryLocalConfig;
  entries: EntryStore;
  proposals: ProposalStore;
  notes: NoteStore;
  records: RecordStore;
  jobs: JobStore;
  model?: ModelProvider;
  signal?: AbortSignal;
}

export type ConsolidationOutcome =
  | { status: 'completed'; key: string; wrote: string[]; proposals: Proposal[]; approved: string[]; diff: BaselineDiff; fallback: boolean }
  | { status: 'skipped'; key: string; reason: string }
  | { status: 'error'; key: string; error: string };

interface SelectedInputs {
  user: SummarySelection;
  project: SummarySelection | null;
}

const targetProjectKey = (target: ConsolidateTarget): string | undefined => {
  if (target.scope === 'project') return target.projectKey;
  if (target.scope === 'all') return target.projectKey;
  return undefined;
};

/** A preference is cross-project only when the same text was extracted in at least two known projects. */
export const crossProjectPreferences = (records: readonly ExtractionRecord[]): string[] => {
  const projectsByPreference = new Map<string, Set<string>>();
  for (const record of records) {
    if (!record.projectKey) continue;
    for (const rawPreference of record.preferences) {
      const preference = rawPreference.trim();
      if (!preference) continue;
      const projects = projectsByPreference.get(preference) ?? new Set<string>();
      projects.add(record.projectKey);
      projectsByPreference.set(preference, projects);
    }
  }
  return [...projectsByPreference.entries()]
    .filter(([, projects]) => projects.size >= 2)
    .map(([preference]) => preference)
    .slice(0, 100);
};

const selectInputs = async (deps: ConsolidationDeps, target: ConsolidateTarget): Promise<SelectedInputs> => {
  const [allEntries, allRecords, allNotes] = await Promise.all([deps.entries.list(), deps.records.list(), deps.notes.list()]);
  const projectKey = targetProjectKey(target);
  const eligibleRecords = allRecords.filter((record) =>
    isRecordEligibleForConsolidation(record, deps.config.extraction.minConfidence),
  );
  const rankedEntries = rankEntries(allEntries.filter((entry) => entry.status === 'active'));
  const maxEntries = deps.config.consolidation.maxEntries;
  const maxNotes = deps.config.consolidation.maxNotes;
  const user: SummarySelection = {
    entries: rankedEntries.filter((entry) => entry.scope === 'user').slice(0, maxEntries),
    // Raw project records must not be dumped into USER_SUMMARY; only recurring preferences are exposed.
    records: [],
    notes: allNotes.filter((note) => note.scope === undefined || note.scope === 'user').slice(0, maxNotes),
    crossProjectPreferences: crossProjectPreferences(eligibleRecords),
  };
  const project: SummarySelection | null = projectKey === undefined ? null : {
    entries: rankedEntries
      .filter((entry) => entry.scope === 'project' && entry.projectKey === projectKey)
      .slice(0, maxEntries),
    // Missing projectKey records are deliberately excluded: they cannot safely be attributed here.
    records: eligibleRecords.filter((record) => record.projectKey === projectKey).slice(0, deps.config.maxRecords),
    // Legacy notes without scope are user/global and must not enter a project summary.
    notes: allNotes.filter((note) => note.scope === 'project' && note.projectKey === projectKey).slice(0, maxNotes),
  };
  return { user, project };
};

const applyProposals = async (
  deps: ConsolidationDeps,
  json: Record<string, unknown>,
  target: ConsolidateTarget,
): Promise<{ proposals: Proposal[]; approved: string[] }> => {
  const forceScope = target.scope === 'user' ? 'user' : target.scope === 'project' ? 'project' : undefined;
  const parsedDrafts = proposalDraftsFromJson(json, targetProjectKey(target), forceScope);
  const drafts: ProposalDraft[] = deps.config.redactSecrets
    ? parsedDrafts.map((draft) => redactProposalDraft(draft))
    : parsedDrafts;
  const proposals: Proposal[] = [];
  const approved: string[] = [];
  for (const draft of drafts) {
    const proposal = await deps.proposals.create(draft);
    if (deps.config.mode === 'auto' && draft.type === 'create') {
      try {
        proposals.push(await deps.proposals.approve(proposal.id));
        approved.push(proposal.id);
      } catch {
        proposals.push(proposal);
      }
    } else {
      proposals.push(proposal);
    }
  }
  return { proposals, approved };
};

export interface ConsolidationOptions {
  force?: boolean;
  createProposals?: boolean;
  /** Scheduler calls must honor config.consolidation.enabled; explicit commands pass true. */
  manual?: boolean;
}

export const runConsolidation = async (
  deps: ConsolidationDeps,
  target: ConsolidateTarget = { scope: 'all' },
  options: ConsolidationOptions = {},
): Promise<ConsolidationOutcome> => {
  const key = target.scope === 'project' ? `project-${target.projectKey}` : target.scope;
  // Scheduler calls leave manual unset/false and honor the switch; explicit commands pass manual:true.
  if (options.manual !== true && !deps.config.consolidation.enabled) {
    return { status: 'skipped', key, reason: 'consolidation.enabled is false' };
  }
  try {
    return await withFileLock(deps.fs, 'maintenance', () =>
      withFileLock(deps.fs, `phase2-${key}`, () => runLocked(deps, target, key, options), deps.config.leaseMs),
    deps.config.leaseMs);
  } catch (error) {
    return { status: 'skipped', key, reason: error instanceof Error ? error.message : String(error) };
  }
};

const runLocked = async (
  deps: ConsolidationDeps,
  target: ConsolidateTarget,
  key: string,
  options: ConsolidationOptions,
): Promise<ConsolidationOutcome> => {
  if (options.force) await deps.jobs.reset('consolidation', key);
  const claim = await deps.jobs.claim('consolidation', key);
  if (!claim) return { status: 'skipped', key, reason: 'consolidation job is not claimable' };
  try {
    const selection = await selectInputs(deps, target);
    const diff = await diffFromBaseline(deps.fs, new Date().toISOString());
    const summaries = await generateSummaryTexts(deps, target, selection, diff);
    const wrote = await writeSummaries(deps, targetProjectKey(target), summaries.userText, summaries.projectText);
    const proposalResult = options.createProposals === false
      ? { proposals: [], approved: [] }
      : await applyProposals(deps, summaries.json, target);
    const finalDiff = await diffFromBaseline(deps.fs, new Date().toISOString());
    await writeBaseline(deps.fs, finalDiff.current);
    await deps.jobs.complete('consolidation', key, claim.token, { wrote, proposals: proposalResult.proposals.length, fallback: summaries.fallback });
    return { status: 'completed', key, wrote, ...proposalResult, diff: finalDiff, fallback: summaries.fallback };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await deps.jobs.fail('consolidation', key, claim.token, message, deps.config.retryDelayMs).catch(() => undefined);
    return { status: 'error', key, error: message };
  }
};

const writeSummaries = async (
  deps: ConsolidationDeps,
  projectKey: string | undefined,
  userText: string | null,
  projectText: string | null,
): Promise<string[]> => {
  const wrote: string[] = [];
  if (userText !== null) {
    await deps.fs.writeAtomic(['USER_SUMMARY.md'], userText);
    wrote.push('USER_SUMMARY.md');
  }
  if (projectText !== null && projectKey) {
    const parts = ['projects', projectKey, 'PROJECT_SUMMARY.md'];
    await deps.fs.writeAtomic(parts, projectText);
    wrote.push(parts.join('/'));
  }
  return wrote;
};
