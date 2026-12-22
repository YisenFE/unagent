import { describe, expect, it } from 'vitest';
import { evaluateExtraction, isRecordEligibleForConsolidation } from '../src/quality.ts';
import type { ExtractionRecord, ExtractionResult } from '../src/types.ts';

const baseResult: ExtractionResult = {
  summary: '',
  slug: 'test',
  keywords: [],
  tags: [],
  preferences: [],
  facts: [],
};

const record = (quality?: ExtractionRecord['quality']): ExtractionRecord => ({
  schemaVersion: 1,
  id: 'rec_test',
  sessionId: 'sess_test',
  createdAt: '2026-01-01T00:00:00.000Z',
  summary: 'test',
  transcript: '',
  keywords: [],
  tags: [],
  preferences: [],
  facts: [],
  redactionApplied: true,
  ...(quality === undefined ? {} : { quality }),
});

describe('evaluateExtraction', () => {
  it('stores a high-confidence reusable preference', () => {
    const quality = evaluateExtraction({
      ...baseResult,
      summary: 'User requires explicit authorization before implementation.',
      preferences: ['Wait for explicit implementation approval.'],
      decision: 'store',
      confidence: 0.92,
    });
    expect(quality.eligible).toBe(true);
    expect(quality.decision).toBe('store');
    expect(quality.confidence).toBe(0.92);
  });

  it('discards an explicit model no-op', () => {
    const quality = evaluateExtraction({ ...baseResult, decision: 'discard', confidence: 0.99 });
    expect(quality.eligible).toBe(false);
    expect(quality.decision).toBe('discard');
    expect(quality.reason).toContain('no durable memory');
  });

  it('discards a one-line keyword-only extraction', () => {
    const quality = evaluateExtraction({ ...baseResult, keywords: ['config'] });
    expect(quality.eligible).toBe(false);
    expect(quality.reason).toContain('no durable summary');
  });

  it('filters low-confidence candidates', () => {
    const quality = evaluateExtraction({
      ...baseResult,
      summary: 'A plausible but uncertain workflow detail.',
      confidence: 0.2,
    }, 0.55);
    expect(quality.eligible).toBe(false);
    expect(quality.reason).toContain('confidence');
  });
});

describe('isRecordEligibleForConsolidation', () => {
  it('accepts legacy records without explicit quality', () => {
    expect(isRecordEligibleForConsolidation(record())).toBe(true);
  });

  it('rejects discarded records', () => {
    expect(isRecordEligibleForConsolidation(record({
      decision: 'discard',
      eligible: false,
      confidence: 1,
      outcome: 'unknown',
      stability: 'unknown',
      evidence: [],
    }))).toBe(false);
  });

  it('rejects records below the configured confidence threshold', () => {
    expect(isRecordEligibleForConsolidation(record({
      decision: 'store',
      eligible: true,
      confidence: 0.4,
      outcome: 'unknown',
      stability: 'unknown',
      evidence: [],
    }), 0.55)).toBe(false);
  });

  it('rejects expired time-bound records', () => {
    const expired = record({
      decision: 'store',
      eligible: true,
      confidence: 0.9,
      outcome: 'success',
      stability: 'versioned',
      evidence: [],
      ttlDays: 1,
      expiresAt: '2020-01-01T00:00:00.000Z',
    });
    expect(isRecordEligibleForConsolidation(expired, 0.55, Date.parse('2026-01-01T00:00:00Z'))).toBe(false);
  });
});
