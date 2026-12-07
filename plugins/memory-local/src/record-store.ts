import type { SafeFs } from './safe-fs.ts';
import { safeSegment } from './text-utils.ts';
import { isObject, type ExtractionRecord } from './types.ts';

export const isExtractionRecord = (value: unknown): value is ExtractionRecord => {
  if (!isObject(value)) return false;
  return value.schemaVersion === 1 && typeof value.id === 'string' && typeof value.sessionId === 'string'
    && typeof value.createdAt === 'string' && typeof value.summary === 'string'
    && typeof value.transcript === 'string' && Array.isArray(value.keywords)
    && Array.isArray(value.tags) && Array.isArray(value.preferences) && Array.isArray(value.facts);
};

export class RecordStore {
  private readonly fs: SafeFs;

  constructor(fs: SafeFs) {
    this.fs = fs;
  }

  private path(sessionId: string): string[] {
    return ['records', `${safeSegment(sessionId)}.json`];
  }

  async write(record: ExtractionRecord): Promise<ExtractionRecord> {
    await this.fs.writeJson(this.path(record.sessionId), record);
    return record;
  }

  async get(sessionId: string): Promise<ExtractionRecord | null> {
    if (!await this.fs.exists(this.path(sessionId))) return null;
    return this.fs.readJson(this.path(sessionId), isExtractionRecord);
  }

  async list(): Promise<ExtractionRecord[]> {
    const files = await this.fs.listFiles(['records']);
    const records: ExtractionRecord[] = [];
    for (const file of files) {
      try { records.push(await this.fs.readJson(file.replace(`${this.fs.root}/`, '').split('/'), isExtractionRecord)); }
      catch { /* ignore corrupt record */ }
    }
    return records.sort((a, b) => (b.sourceUpdatedAt ?? b.createdAt).localeCompare(a.sourceUpdatedAt ?? a.createdAt));
  }
}
