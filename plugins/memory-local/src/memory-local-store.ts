import type { MemoryLocalConfig } from './config.ts';
import { EntryStore } from './entry-store.ts';
import { JobStore } from './job-store.ts';
import { NoteStore } from './note-store.ts';
import { ProposalStore } from './proposal-store.ts';
import { RecordStore } from './record-store.ts';
import { SafeFs } from './safe-fs.ts';

/** Owns all file-backed memory stores for one plugin/kernel scope. */
export class MemoryLocalStore {
  readonly fs: SafeFs;
  readonly entries: EntryStore;
  readonly proposals: ProposalStore;
  readonly notes: NoteStore;
  readonly records: RecordStore;
  readonly jobs: JobStore;

  private constructor(fs: SafeFs, entries: EntryStore, proposals: ProposalStore, notes: NoteStore, records: RecordStore, jobs: JobStore) {
    this.fs = fs;
    this.entries = entries;
    this.proposals = proposals;
    this.notes = notes;
    this.records = records;
    this.jobs = jobs;
  }

  static async open(config: MemoryLocalConfig): Promise<MemoryLocalStore> {
    const fs = await SafeFs.open(config.dir);
    const entries = new EntryStore(fs);
    const proposals = new ProposalStore(fs, entries);
    const notes = new NoteStore(fs);
    const records = new RecordStore(fs);
    const jobs = new JobStore(fs, config.leaseMs, config.maxRetries);
    await entries.rebuildIndex().catch(() => undefined);
    return new MemoryLocalStore(fs, entries, proposals, notes, records, jobs);
  }
}
