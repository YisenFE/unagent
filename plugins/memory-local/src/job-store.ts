import { randomBytes } from 'node:crypto';
import type { JsonValue } from '@unagent/contracts';
import type { SafeFs } from './safe-fs.ts';
import { newId, nowIso, safeSegment } from './text-utils.ts';
import { isObject, type JobState } from './types.ts';

export const isJobState = (value: unknown): value is JobState => {
  if (!isObject(value)) return false;
  return value.schemaVersion === 1 && typeof value.id === 'string'
    && (value.kind === 'extraction' || value.kind === 'consolidation')
    && typeof value.key === 'string' && typeof value.file === 'string'
    && ['pending','running','done','error'].includes(String(value.status))
    && typeof value.createdAt === 'string' && typeof value.attempts === 'number'
    && typeof value.retryRemaining === 'number';
};

export interface ClaimedJob { job: JobState; token: string }

export class JobStore {
  private readonly fs: SafeFs;
  private readonly leaseMs: number;
  private readonly maxRetries: number;

  constructor(fs: SafeFs, leaseMs: number, maxRetries: number) {
    this.fs = fs;
    this.leaseMs = leaseMs;
    this.maxRetries = maxRetries;
  }

  fileName(kind: JobState['kind'], key: string): string {
    const safeKey = safeSegment(key);
    return kind === 'extraction' ? `phase1-${safeKey}.json` : `phase2-${safeKey}.json`;
  }

  private path(kind: JobState['kind'], key: string, file?: string): string[] {
    return ['jobs', file ?? this.fileName(kind, key)];
  }

  async get(kind: JobState['kind'], key: string): Promise<JobState | null> {
    const file = this.fileName(kind, key);
    if (!await this.fs.exists(this.path(kind, key, file))) return null;
    return this.fs.readJson(this.path(kind, key, file), isJobState);
  }

  async reset(kind: JobState['kind'], key: string, result?: JsonValue): Promise<JobState> {
    const file = this.fileName(kind, key);
    const job: JobState = {
      schemaVersion: 1, id: newId('job'), kind, key, file, status: 'pending',
      createdAt: nowIso(), attempts: 0, retryRemaining: this.maxRetries,
      ...(result === undefined ? {} : { result }),
    };
    await this.fs.writeJson(this.path(kind, key, file), job);
    return job;
  }

  async claim(kind: JobState['kind'], key: string, workerId = 'local'): Promise<ClaimedJob | null> {
    const current = await this.get(kind, key) ?? await this.reset(kind, key);
    const now = Date.now();
    const leaseExpired = current.leaseUntil !== undefined && Date.parse(current.leaseUntil) < now;
    const retryReady = current.retryAt === undefined || Date.parse(current.retryAt) <= now;
    const claimable = current.status === 'pending'
      || (current.status === 'error' && current.retryRemaining > 0 && retryReady)
      || (current.status === 'running' && leaseExpired);
    if (!claimable) return null;
    const token = randomBytes(12).toString('hex');
    const job: JobState = {
      ...current, status: 'running', workerId, ownershipToken: token,
      attempts: current.attempts + 1, startedAt: nowIso(),
      leaseUntil: nowIso(now + this.leaseMs), lastError: undefined, retryAt: undefined,
    };
    await this.fs.writeJson(this.path(kind, key), job);
    return { job, token };
  }

  private async owned(kind: JobState['kind'], key: string, token: string): Promise<JobState> {
    const job = await this.get(kind, key);
    if (!job || job.ownershipToken !== token || job.status !== 'running') throw new Error('job ownership token is no longer valid');
    return job;
  }

  async complete(kind: JobState['kind'], key: string, token: string, result?: JsonValue): Promise<JobState> {
    const owned = await this.owned(kind, key, token);
    const job: JobState = { ...owned, status: 'done', finishedAt: nowIso(), ownershipToken: undefined, leaseUntil: undefined, ...(result === undefined ? {} : { result }) };
    await this.fs.writeJson(this.path(kind, key), job);
    return job;
  }

  async fail(kind: JobState['kind'], key: string, token: string, message: string, retryDelayMs: number): Promise<JobState> {
    const owned = await this.owned(kind, key, token);
    const retryRemaining = Math.max(0, this.maxRetries - owned.attempts);
    const job: JobState = {
      ...owned, status: 'error', finishedAt: nowIso(), ownershipToken: undefined,
      leaseUntil: undefined, lastError: message.slice(0, 1000), retryRemaining,
      ...(retryRemaining > 0 ? { retryAt: nowIso(Date.now() + retryDelayMs) } : {}),
    };
    await this.fs.writeJson(this.path(kind, key), job);
    return job;
  }

  async list(): Promise<JobState[]> {
    const files = await this.fs.listFiles(['jobs']);
    const jobs: JobState[] = [];
    for (const file of files) {
      try { jobs.push(await this.fs.readJson(file.replace(`${this.fs.root}/`, '').split('/'), isJobState)); }
      catch { /* ignore invalid job */ }
    }
    return jobs.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
}
