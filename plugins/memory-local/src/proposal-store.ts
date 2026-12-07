import type { EntryStore } from './entry-store.ts';
import { serializeMarkdown } from './frontmatter.ts';
import { withFileLock } from './locks.ts';
import type { SafeFs } from './safe-fs.ts';
import { assertDomainId, newId, nowIso } from './text-utils.ts';
import { isObject, type Proposal, type ProposalDraft } from './types.ts';

export const isProposal = (value: unknown): value is Proposal => {
  if (!isObject(value)) return false;
  return value.schemaVersion === 1 && typeof value.id === 'string' && value.kind === 'memory-proposal'
    && ['create','merge','supersede','forget'].includes(String(value.type))
    && ['pending','approved','rejected'].includes(String(value.status))
    && typeof value.title === 'string' && typeof value.createdAt === 'string';
};

export class ProposalStore {
  private readonly fs: SafeFs;
  private readonly entries: EntryStore;
  private readonly decisions = new Map<string, Promise<unknown>>();

  constructor(fs: SafeFs, entries: EntryStore) {
    this.fs = fs;
    this.entries = entries;
  }

  /** Serializes same-process decisions; the file lock still coordinates separate daemon processes. */
  private async serializeDecision<T>(id: string, decision: () => Promise<T>): Promise<T> {
    const previous = this.decisions.get(id) ?? Promise.resolve();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const next = previous.catch(() => undefined).then(() => gate);
    this.decisions.set(id, next);
    await previous.catch(() => undefined);
    try {
      return await decision();
    } finally {
      release();
      if (this.decisions.get(id) === next) this.decisions.delete(id);
    }
  }

  private file(status: Proposal['status'], id: string): string[] {
    assertDomainId(id);
    return ['proposals', status, `${id}.json`];
  }

  async create(draft: ProposalDraft): Promise<Proposal> {
    if (draft.title.trim() === '') throw new Error('proposal title is required');
    if (draft.type === 'create' && !draft.entry) throw new Error('create proposal requires entry');
    if ((draft.type === 'merge' || draft.type === 'supersede' || draft.type === 'forget') && !draft.targetId) {
      throw new Error(`${draft.type} proposal requires targetId`);
    }
    const proposal: Proposal = {
      schemaVersion: 1, id: newId('prop'), kind: 'memory-proposal', status: 'pending',
      type: draft.type, title: draft.title.trim(),
      ...(draft.reason === undefined ? {} : { reason: draft.reason }),
      ...(draft.entry === undefined ? {} : { entry: draft.entry }),
      ...(draft.targetId === undefined ? {} : { targetId: draft.targetId }),
      createdAt: nowIso(),
    };
    await this.fs.writeJson(this.file('pending', proposal.id), proposal);
    return proposal;
  }

  async list(status: Proposal['status'] = 'pending'): Promise<Proposal[]> {
    const files = await this.fs.listFiles(['proposals', status]);
    const result: Proposal[] = [];
    for (const file of files) {
      try { result.push(await this.fs.readJson(file.replace(`${this.fs.root}/`, '').split('/'), isProposal)); }
      catch { /* ignore corrupt proposal */ }
    }
    return result.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async listPending(): Promise<Proposal[]> { return this.list('pending'); }

  async get(id: string): Promise<Proposal> {
    assertDomainId(id);
    // Terminal files win if a crash left both the old pending file and decided file behind.
    for (const status of ['approved', 'rejected', 'pending'] as const) {
      if (await this.fs.exists(this.file(status, id))) return this.fs.readJson(this.file(status, id), isProposal);
    }
    throw new Error(`proposal not found: ${id}`);
  }

  private async decide(id: string, status: 'approved' | 'rejected', reason?: string, appliedEntryId?: string): Promise<Proposal> {
    const proposal = await this.get(id);
    if (proposal.status !== 'pending') throw new Error(`proposal ${id} is already ${proposal.status}`);
    const decided: Proposal = { ...proposal, status, decidedAt: nowIso(), ...(reason === undefined ? {} : { decisionReason: reason }), ...(appliedEntryId === undefined ? {} : { appliedEntryId }) };
    await this.fs.writeJson(this.file(status, id), decided);
    await this.fs.remove(this.file('pending', id));
    return decided;
  }

  async approve(id: string): Promise<Proposal> {
    return this.serializeDecision(id, () => withFileLock(this.fs, `proposal-${id}`, async () => {
      const current = await this.get(id);
      if (current.status === 'approved') return current;
      return this.approveLocked(id);
    }));
  }

  private async approveLocked(id: string): Promise<Proposal> {
    const proposal = await this.get(id);
    if (proposal.status !== 'pending') throw new Error(`proposal ${id} is already ${proposal.status}`);
    let appliedEntryId: string | undefined;
    if (proposal.type === 'create' && proposal.entry) {
      appliedEntryId = (await this.entries.create({ ...proposal.entry, source: { kind: 'proposal', proposalId: id } })).id;
    } else if (proposal.type === 'merge' && proposal.targetId && proposal.entry) {
      const merged = await this.entries.updateContent(proposal.targetId, proposal.entry);
      appliedEntryId = merged.id;
    } else if (proposal.type === 'supersede' && proposal.targetId && proposal.entry) {
      const created = await this.entries.create({ ...proposal.entry, source: { kind: 'proposal', proposalId: id } });
      await this.entries.supersede(proposal.targetId, created.id);
      appliedEntryId = created.id;
    } else if (proposal.type === 'forget' && proposal.targetId) {
      await this.entries.forget(proposal.targetId, false);
      appliedEntryId = proposal.targetId;
    } else {
      throw new Error(`proposal ${id} is missing payload for ${proposal.type}`);
    }
    return this.decide(id, 'approved', undefined, appliedEntryId);
  }

  async reject(id: string, reason?: string): Promise<Proposal> {
    return this.serializeDecision(id, () => withFileLock(this.fs, `proposal-${id}`, async () => {
      const current = await this.get(id);
      if (current.status === 'rejected') return current;
      return this.decide(id, 'rejected', reason);
    }));
  }
}

// Markdown serializer is re-exported for callers that persist proposal-adjacent artifacts.
export { serializeMarkdown };
