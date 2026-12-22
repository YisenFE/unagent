import type {
  ExtractionQuality,
  ExtractionRecord,
  ExtractionResult,
  MemoryOutcome,
  MemoryStability,
} from './types.ts';

export const DEFAULT_MIN_CONFIDENCE = 0.55;

export const clampConfidence = (value: unknown, fallback = 0.6): number => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(1, Math.max(0, value));
};

export const normalizeStability = (value: unknown): MemoryStability => {
  if (value === 'stable' || value === 'versioned' || value === 'ephemeral') return value;
  return 'unknown';
};

export const normalizeOutcome = (value: unknown): MemoryOutcome => {
  if (value === 'success' || value === 'partial' || value === 'uncertain' || value === 'fail') return value;
  return 'unknown';
};

const hasMeaningfulSignal = (result: ExtractionResult): boolean => {
  const summary = result.summary.trim();
  if (summary.length >= 12) return true;
  return result.preferences.length > 0 || result.facts.length > 0;
};

const defaultTtlDays = (stability: MemoryStability): number | undefined => {
  if (stability === 'ephemeral') return 14;
  if (stability === 'versioned') return 90;
  if (stability === 'unknown') return 180;
  return undefined;
};

const normalizeTtlDays = (value: unknown, stability: MemoryStability): number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.min(3650, Math.max(1, Math.round(value)));
  }
  return defaultTtlDays(stability);
};

export const evaluateExtraction = (
  result: ExtractionResult,
  minConfidence: number = DEFAULT_MIN_CONFIDENCE,
  referenceDate: Date = new Date(),
): ExtractionQuality => {
  const confidence = clampConfidence(result.confidence);
  const outcome = normalizeOutcome(result.outcome);
  const stability = normalizeStability(result.stability);
  const evidence = (result.evidence ?? []).slice(0, 12);
  const explicitDiscard = result.decision === 'discard';
  const meaningful = hasMeaningfulSignal(result);
  const confidenceThreshold = Math.min(1, Math.max(0, minConfidence));
  const ttlDays = normalizeTtlDays(result.ttlDays, stability);
  const expiresAt = ttlDays === undefined
    ? undefined
    : new Date(referenceDate.getTime() + ttlDays * 86_400_000).toISOString();

  let reason: string | undefined;
  if (explicitDiscard) reason = 'model marked the session as having no durable memory';
  else if (!meaningful) reason = 'extraction has no durable summary, preference, or fact';
  else if (confidence < confidenceThreshold) reason = `confidence ${confidence.toFixed(2)} below ${confidenceThreshold.toFixed(2)}`;

  const eligible = reason === undefined;
  return {
    decision: eligible ? 'store' : 'discard',
    eligible,
    confidence,
    outcome,
    stability,
    ...(reason === undefined ? {} : { reason }),
    evidence,
    ...(ttlDays === undefined ? {} : { ttlDays }),
    ...(expiresAt === undefined ? {} : { expiresAt }),
  };
};

export const recordQuality = (record: ExtractionRecord): ExtractionQuality =>
  record.quality ?? {
    // Records written before quality gates existed remain eligible so existing
    // human/operator memories are not silently lost. New records always carry
    // an explicit quality object.
    decision: 'store',
    eligible: true,
    confidence: 0.6,
    outcome: 'unknown',
    stability: 'unknown',
    evidence: [],
  };

export const isExpiredRecord = (record: ExtractionRecord, now: number = Date.now()): boolean => {
  const expiresAt = record.quality?.expiresAt;
  return expiresAt !== undefined && Number.isFinite(Date.parse(expiresAt)) && Date.parse(expiresAt) < now;
};

export const isRecordEligibleForConsolidation = (
  record: ExtractionRecord,
  minConfidence: number = DEFAULT_MIN_CONFIDENCE,
  now: number = Date.now(),
): boolean => {
  const quality = recordQuality(record);
  if (quality.decision === 'discard' || quality.eligible === false) return false;
  if (isExpiredRecord(record, now)) return false;
  return quality.confidence >= Math.min(1, Math.max(0, minConfidence));
};
