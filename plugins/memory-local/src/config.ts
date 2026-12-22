import { HarnessError, configObject } from '@unagent/contracts';

export const MEMORY_LOCAL_PLUGIN = 'memory-local';
export const MEMORY_MODES = ['off', 'manual', 'assist', 'auto'] as const;
export type MemoryMode = (typeof MEMORY_MODES)[number];

export interface MemoryExtractionConfig { enabled: boolean; maxSourceChars: number; timeoutMs: number; minConfidence: number }
export interface MemoryConsolidationConfig { enabled: boolean; maxEntries: number; maxNotes: number; timeoutMs: number }
export interface MemorySchedulerConfig { enabled: boolean; intervalMs: number; runOnStart: boolean }

export interface MemoryLocalConfig {
  dir: string;
  mode: MemoryMode;
  useMemories: boolean;
  registerTools: boolean;
  maxSectionChars: number;
  summaryMaxChars: number;
  userMaxChars: number;
  projectMaxChars: number;
  extraction: MemoryExtractionConfig;
  consolidation: MemoryConsolidationConfig;
  scheduler: MemorySchedulerConfig;
  redactSecrets: boolean;
  maxSessionAgeDays: number;
  minSessionIdleHours: number;
  maxSessionsPerTick: number;
  leaseMs: number;
  retryDelayMs: number;
  maxRetries: number;
  maxRecords: number;
  cooldownMs: number;
  maxUnusedDays: number;
  searchMaxResults: number;
}

const DEFAULTS: Omit<MemoryLocalConfig, 'dir'> = {
  mode: 'manual', useMemories: true, registerTools: true, maxSectionChars: 12000,
  summaryMaxChars: 10000, userMaxChars: 4000, projectMaxChars: 7000,
  extraction: { enabled: false, maxSourceChars: 60000, timeoutMs: 120000, minConfidence: 0.55 },
  consolidation: { enabled: true, maxEntries: 80, maxNotes: 50, timeoutMs: 120000 },
  scheduler: { enabled: false, intervalMs: 1800000, runOnStart: false },
  redactSecrets: true, maxSessionAgeDays: 30, minSessionIdleHours: 6, maxSessionsPerTick: 2,
  leaseMs: 1800000, retryDelayMs: 900000, maxRetries: 3, maxRecords: 80,
  cooldownMs: 21600000, maxUnusedDays: 90, searchMaxResults: 20,
};

const fail = (message: string): never => {
  throw new HarnessError('config_invalid', `${MEMORY_LOCAL_PLUGIN}: ${message}`);
};
const objectField = (value: unknown, key: string): Record<string, unknown> => {
  if (value === undefined) return {};
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail(`"${key}" must be an object`);
  return value as Record<string, unknown>;
};
const allowedKeys = (obj: Record<string, unknown>, keys: readonly string[], path: string): void => {
  for (const key of Object.keys(obj)) if (!keys.includes(key)) fail(`unknown configuration key ${path}${key}`);
};
const booleanField = (obj: Record<string, unknown>, key: string, fallback: boolean): boolean => {
  const value = obj[key] ?? fallback;
  if (typeof value !== 'boolean') return fail(`"${key}" must be a boolean`);
  return value;
};
const numberField = (obj: Record<string, unknown>, key: string, fallback: number, options: { integer?: boolean; min?: number; max?: number } = {}): number => {
  const value = obj[key] ?? fallback;
  if (typeof value !== 'number' || !Number.isFinite(value)) return fail(`"${key}" must be finite`);
  if (options.integer && !Number.isInteger(value)) return fail(`"${key}" must be an integer`);
  if (options.min !== undefined && value < options.min) return fail(`"${key}" must be >= ${options.min}`);
  if (options.max !== undefined && value > options.max) return fail(`"${key}" must be <= ${options.max}`);
  return value;
};

/**
 * Applies session-scoped section overrides (from `pluginSettings['memory-local']`)
 * to the process config. Only the values that govern prompt injection are
 * per-session; the store, scheduler and tool registration stay process-level.
 * Invalid overrides are ignored rather than failing the turn (the section is
 * best-effort), but valid values are clamped/derived exactly like file config.
 */
export const applySectionOverrides = (config: MemoryLocalConfig, raw: unknown): MemoryLocalConfig => {
  if (raw === undefined || raw === null || typeof raw !== 'object' || Array.isArray(raw)) return config;
  const override = raw as Record<string, unknown>;
  let mode = config.mode;
  if (override.mode !== undefined) {
    if (typeof override.mode === 'string' && (MEMORY_MODES as readonly string[]).includes(override.mode)) {
      mode = override.mode as MemoryMode;
    }
  }
  let useMemories = config.useMemories;
  if (typeof override.useMemories === 'boolean') useMemories = override.useMemories;
  let maxSectionChars = config.maxSectionChars;
  if (typeof override.maxSectionChars === 'number' && Number.isFinite(override.maxSectionChars)) {
    maxSectionChars = Math.min(100_000, Math.max(200, Math.round(override.maxSectionChars)));
  }
  const userMaxChars = Math.max(100, Math.floor(maxSectionChars / 3));
  const projectMaxChars = Math.max(100, maxSectionChars - userMaxChars - 1000);
  return { ...config, mode, useMemories, maxSectionChars, userMaxChars, projectMaxChars };
};

export const resolveMemoryLocalConfig = (raw: unknown): MemoryLocalConfig => {
  const root = configObject(MEMORY_LOCAL_PLUGIN, raw);
  allowedKeys(root, ['dir','mode','useMemories','registerTools','maxSectionChars','summaryMaxChars','userMaxChars','projectMaxChars','extraction','consolidation','scheduler','redactSecrets','maxSessionAgeDays','minSessionIdleHours','maxSessionsPerTick','leaseMs','retryDelayMs','maxRetries','maxRecords','cooldownMs','maxUnusedDays','searchMaxResults'], '');
  if (typeof root.dir !== 'string' || root.dir.trim() === '') return fail('"dir" is required and must be a non-empty string');
  const modeValue = root.mode ?? DEFAULTS.mode;
  if (typeof modeValue !== 'string' || !(MEMORY_MODES as readonly string[]).includes(modeValue)) return fail('invalid mode');
  const extractionRaw = objectField(root.extraction, 'extraction');
  allowedKeys(extractionRaw, ['enabled','maxSourceChars','timeoutMs','minConfidence'], 'extraction.');
  const consolidationRaw = objectField(root.consolidation, 'consolidation');
  allowedKeys(consolidationRaw, ['enabled','maxEntries','maxNotes','timeoutMs'], 'consolidation.');
  const schedulerRaw = objectField(root.scheduler, 'scheduler');
  allowedKeys(schedulerRaw, ['enabled','intervalMs','runOnStart'], 'scheduler.');
  const maxSectionChars = numberField(root,'maxSectionChars',DEFAULTS.maxSectionChars,{integer:true,min:200});
  const derivedUserMaxChars = Math.max(100, Math.floor(maxSectionChars / 3));
  const derivedProjectMaxChars = Math.max(100, maxSectionChars - derivedUserMaxChars - 1000);
  return {
    dir: root.dir, mode: modeValue as MemoryMode,
    useMemories: booleanField(root,'useMemories',DEFAULTS.useMemories),
    registerTools: booleanField(root,'registerTools',DEFAULTS.registerTools),
    maxSectionChars,
    summaryMaxChars: numberField(root,'summaryMaxChars',DEFAULTS.summaryMaxChars,{integer:true,min:1000,max:100000}),
    userMaxChars: root.userMaxChars === undefined
      ? derivedUserMaxChars
      : numberField(root,'userMaxChars',DEFAULTS.userMaxChars,{integer:true,min:100}),
    projectMaxChars: root.projectMaxChars === undefined
      ? derivedProjectMaxChars
      : numberField(root,'projectMaxChars',DEFAULTS.projectMaxChars,{integer:true,min:100}),
    extraction: {
      enabled: booleanField(extractionRaw,'enabled',false),
      maxSourceChars: numberField(extractionRaw,'maxSourceChars',60000,{integer:true,min:1000}),
      timeoutMs: numberField(extractionRaw,'timeoutMs',120000,{integer:true,min:1000}),
      minConfidence: numberField(extractionRaw,'minConfidence',0.55,{min:0,max:1}),
    },
    consolidation: {
      enabled: booleanField(consolidationRaw,'enabled',true),
      maxEntries: numberField(consolidationRaw,'maxEntries',80,{integer:true,min:1}),
      maxNotes: numberField(consolidationRaw,'maxNotes',50,{integer:true,min:0}),
      timeoutMs: numberField(consolidationRaw,'timeoutMs',120000,{integer:true,min:1000}),
    },
    scheduler: {
      enabled: booleanField(schedulerRaw,'enabled',false),
      intervalMs: numberField(schedulerRaw,'intervalMs',1800000,{integer:true,min:1000}),
      runOnStart: booleanField(schedulerRaw,'runOnStart',false),
    },
    redactSecrets: booleanField(root,'redactSecrets',true),
    maxSessionAgeDays: numberField(root,'maxSessionAgeDays',30,{min:0}),
    minSessionIdleHours: numberField(root,'minSessionIdleHours',6,{min:0}),
    maxSessionsPerTick: numberField(root,'maxSessionsPerTick',2,{integer:true,min:1}),
    leaseMs: numberField(root,'leaseMs',1800000,{integer:true,min:1000}),
    retryDelayMs: numberField(root,'retryDelayMs',900000,{integer:true,min:0}),
    maxRetries: numberField(root,'maxRetries',3,{integer:true,min:0}),
    maxRecords: numberField(root,'maxRecords',80,{integer:true,min:1}),
    cooldownMs: numberField(root,'cooldownMs',21600000,{integer:true,min:0}),
    maxUnusedDays: numberField(root,'maxUnusedDays',90,{integer:true,min:1}),
    searchMaxResults: numberField(root,'searchMaxResults',20,{integer:true,min:1}),
  };
};
