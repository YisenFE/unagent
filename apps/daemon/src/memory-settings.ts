import { HarnessError } from '@unagent/contracts';

/** How actively memory runs. The local memory plugin owns the exact behavior of each level. */
export type MemoryMode = 'off' | 'manual' | 'assist' | 'auto';

/** `[memory.extraction]`: turning finished sessions into candidate memory records. */
export interface MemoryExtractionSettings {
  enabled: boolean;
  maxSessionAgeDays: number;
  minSessionIdleHours: number;
  maxSessionsPerTick: number;
  redactSecrets: boolean;
  minConfidence: number;
}

/** `[memory.consolidation]`: merging and compacting stored memory records. */
export interface MemoryConsolidationSettings {
  enabled: boolean;
  maxRecords: number;
  cooldownMinutes: number;
  summaryMaxChars: number;
}

/** `[memory]` of settings.toml after validation; snake_case in the file, camelCase here. */
export interface MemorySettings {
  mode: MemoryMode;
  useMemories: boolean;
  registerTools: boolean;
  maxSectionChars: number;
  extraction: MemoryExtractionSettings;
  consolidation: MemoryConsolidationSettings;
}

export const DEFAULT_MEMORY_SETTINGS: MemorySettings = {
  mode: 'manual',
  useMemories: true,
  registerTools: true,
  maxSectionChars: 12_000,
  extraction: {
    enabled: false,
    maxSessionAgeDays: 30,
    minSessionIdleHours: 6,
    maxSessionsPerTick: 2,
    redactSecrets: true,
    minConfidence: 0.55,
  },
  consolidation: {
    enabled: false,
    maxRecords: 128,
    cooldownMinutes: 60,
    summaryMaxChars: 10_000,
  },
};

const MODES = ['off', 'manual', 'assist', 'auto'] as const;

const fail = (file: string, path: string, message: string): never => {
  throw new HarnessError('config_invalid', `${file}: [${path}] ${message}`);
};

const readTable = (file: string, value: unknown, path: string): Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail(file, path, 'must be a table');
  return value as Record<string, unknown>;
};

const readBoolean = (file: string, table: Record<string, unknown>, key: string, path: string, fallback: boolean): boolean => {
  const value = table[key];
  if (value === undefined) return fallback;
  if (typeof value !== 'boolean') return fail(file, path, `${key} must be true or false`);
  return value;
};

const readInteger = (
  file: string,
  table: Record<string, unknown>,
  key: string,
  path: string,
  fallback: number,
  min: number,
  max: number,
): number => {
  const value = table[key];
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isInteger(value)) return fail(file, path, `${key} must be an integer`);
  if (value < min || value > max) return fail(file, path, `${key} must be between ${min} and ${max}`);
  return value;
};

/** Unlike the other bounds, idle hours accept fractions such as 0.5. */
const readBoundedNumber = (
  file: string,
  table: Record<string, unknown>,
  key: string,
  path: string,
  fallback: number,
  min: number,
  max: number,
): number => {
  const value = table[key];
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value)) return fail(file, path, `${key} must be a number`);
  if (value < min || value > max) return fail(file, path, `${key} must be between ${min} and ${max}`);
  return value;
};

const readMode = (file: string, table: Record<string, unknown>): MemoryMode => {
  const value = table.mode;
  if (value === undefined) return DEFAULT_MEMORY_SETTINGS.mode;
  if (typeof value !== 'string' || !(MODES as readonly string[]).includes(value)) {
    fail(file, 'memory', `mode must be one of ${MODES.join(', ')}`);
  }
  return value as MemoryMode;
};

const readExtraction = (file: string, raw: unknown): MemoryExtractionSettings => {
  const path = 'memory.extraction';
  const table = raw === undefined ? {} : readTable(file, raw, path);
  const defaults = DEFAULT_MEMORY_SETTINGS.extraction;
  return {
    enabled: readBoolean(file, table, 'enabled', path, defaults.enabled),
    maxSessionAgeDays: readInteger(file, table, 'max_session_age_days', path, defaults.maxSessionAgeDays, 1, 365),
    minSessionIdleHours: readBoundedNumber(file, table, 'min_session_idle_hours', path, defaults.minSessionIdleHours, 0, 168),
    maxSessionsPerTick: readInteger(file, table, 'max_sessions_per_tick', path, defaults.maxSessionsPerTick, 1, 20),
    redactSecrets: readBoolean(file, table, 'redact_secrets', path, defaults.redactSecrets),
    minConfidence: readBoundedNumber(file, table, 'min_confidence', path, defaults.minConfidence, 0, 1),
  };
};

const readConsolidation = (file: string, raw: unknown): MemoryConsolidationSettings => {
  const path = 'memory.consolidation';
  const table = raw === undefined ? {} : readTable(file, raw, path);
  const defaults = DEFAULT_MEMORY_SETTINGS.consolidation;
  return {
    enabled: readBoolean(file, table, 'enabled', path, defaults.enabled),
    maxRecords: readInteger(file, table, 'max_records', path, defaults.maxRecords, 1, 1000),
    cooldownMinutes: readInteger(file, table, 'cooldown_minutes', path, defaults.cooldownMinutes, 1, 10080),
    summaryMaxChars: readInteger(file, table, 'summary_max_chars', path, defaults.summaryMaxChars, 1000, 100_000),
  };
};

/**
 * Reads `[memory]` of settings.toml. Absent tables/keys take
 * DEFAULT_MEMORY_SETTINGS; unknown keys are left alone, matching the other
 * settings sections. Type and range mistakes throw `config_invalid` carrying
 * the file and the `[memory...]` path.
 */
export const readMemorySettings = (file: string, raw?: unknown): MemorySettings => {
  if (raw === undefined) return DEFAULT_MEMORY_SETTINGS;
  const table = readTable(file, raw, 'memory');
  return {
    mode: readMode(file, table),
    useMemories: readBoolean(file, table, 'use_memories', 'memory', DEFAULT_MEMORY_SETTINGS.useMemories),
    registerTools: readBoolean(file, table, 'register_tools', 'memory', DEFAULT_MEMORY_SETTINGS.registerTools),
    maxSectionChars: readInteger(file, table, 'max_section_chars', 'memory', DEFAULT_MEMORY_SETTINGS.maxSectionChars, 1000, 100_000),
    extraction: readExtraction(file, table.extraction),
    consolidation: readConsolidation(file, table.consolidation),
  };
};
