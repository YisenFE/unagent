import type { JsonValue } from '@unagent/contracts';

export type EntryScope = 'user' | 'project';
export type EntryStatus = 'active' | 'archived' | 'superseded';
export type ProposalType = 'create' | 'merge' | 'supersede' | 'forget';
export type ProposalStatus = 'pending' | 'approved' | 'rejected';
export type JobStatus = 'pending' | 'running' | 'done' | 'error';

export interface EntrySource {
  kind: 'manual' | 'tool' | 'session' | 'proposal' | 'consolidation' | 'note';
  sessionId?: string;
  proposalId?: string;
  noteId?: string;
}

export interface EntryDraft {
  scope: EntryScope;
  projectKey?: string;
  title: string;
  body: string;
  description?: string;
  tags?: string[];
  confidence?: number;
  source?: EntrySource;
}

export interface EntryMeta {
  schemaVersion: 1;
  id: string;
  kind: 'memory-entry';
  scope: EntryScope;
  projectKey?: string;
  title: string;
  description: string;
  tags: string[];
  status: EntryStatus;
  confidence: number;
  source: EntrySource;
  useCount: number;
  createdAt: string;
  updatedAt: string;
  lastUsedAt?: string;
  supersededBy?: string;
}

export interface MemoryEntry extends EntryMeta {
  body: string;
}

export interface SearchOptions {
  query: string;
  scope?: EntryScope;
  projectKey?: string;
  includeArchived?: boolean;
  limit?: number;
}

export interface SearchHit {
  entry: MemoryEntry;
  score: number;
  matches: string[];
}

export interface ProposalDraft {
  type: ProposalType;
  title: string;
  reason?: string;
  entry?: EntryDraft;
  targetId?: string;
}

export interface Proposal extends ProposalDraft {
  schemaVersion: 1;
  id: string;
  kind: 'memory-proposal';
  status: ProposalStatus;
  createdAt: string;
  decidedAt?: string;
  decisionReason?: string;
  appliedEntryId?: string;
}

export interface Note {
  schemaVersion: 1;
  id: string;
  kind: 'memory-note';
  createdAt: string;
  text: string;
  file: string;
  /** Missing on older notes: treated as user/global for user consolidation, never as project input. */
  scope?: 'user' | 'project';
  projectKey?: string;
}

export interface TranscriptMessage {
  role: 'user' | 'assistant' | 'tool';
  text: string;
  toolName?: string;
  error?: boolean;
}

export type MemoryDecision = 'store' | 'discard';
export type MemoryStability = 'stable' | 'versioned' | 'ephemeral' | 'unknown';
export type MemoryOutcome = 'success' | 'partial' | 'uncertain' | 'fail' | 'unknown';
export type ProjectScopeKind = 'git' | 'directory' | 'broad';

export interface ExtractionQuality {
  decision: MemoryDecision;
  eligible: boolean;
  confidence: number;
  outcome: MemoryOutcome;
  stability: MemoryStability;
  reason?: string;
  evidence: string[];
  ttlDays?: number;
  expiresAt?: string;
}

export interface ExtractionResult {
  summary: string;
  slug: string;
  keywords: string[];
  tags: string[];
  preferences: string[];
  facts: string[];
  decision?: MemoryDecision;
  confidence?: number;
  outcome?: MemoryOutcome;
  stability?: MemoryStability;
  evidence?: string[];
  qualityReason?: string;
  ttlDays?: number;
}

export interface ExtractionRecord {
  schemaVersion: 1;
  id: string;
  sessionId: string;
  projectKey?: string;
  projectName?: string;
  projectScopeKind?: ProjectScopeKind;
  cwd?: string;
  createdAt: string;
  sourceCreatedAt?: string;
  sourceUpdatedAt?: string;
  summary: string;
  transcript: string;
  keywords: string[];
  tags: string[];
  preferences: string[];
  facts: string[];
  quality?: ExtractionQuality;
  redactionApplied: boolean;
}

export interface ConsolidationResult {
  noChange?: boolean;
  userSummary?: string;
  projectSummary?: string;
  proposals?: ProposalDraft[];
}

export interface JobState {
  schemaVersion: 1;
  id: string;
  kind: 'extraction' | 'consolidation';
  key: string;
  file: string;
  status: JobStatus;
  workerId?: string;
  ownershipToken?: string;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  leaseUntil?: string;
  retryAt?: string;
  attempts: number;
  retryRemaining: number;
  lastError?: string;
  result?: JsonValue;
}

export const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
