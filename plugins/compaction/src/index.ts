import {
  configNumber,
  configObject,
  definePlugin,
  HarnessError,
  type PluginEventSpec,
} from '@unagent/contracts';
import { COMPACTION_EVENT, COMPACTION_PLUGIN, createCompactContext } from './project.ts';
import { createCompactCommand } from './command.ts';
import { createCompactionSalvage } from './salvage.ts';
import { CompactionCoordinator } from './coordinator.ts';
import { createReadOutputTool } from './read-output.ts';

export { COMPACTION_EVENT, COMPACTION_PLUGIN, latestCompaction, projectHistory, createProjectHistory, capToolMessages, projectResult, summaryMessage, type CompactionAnchor, type CompactionPayload, type ProjectOptions } from './project.ts';
export { planCompaction, planSalvage, groupMessages, type CompactPlan } from './plan.ts';
export { createCompactionSalvage, keepForPressure } from './salvage.ts';
export { createCompactCommand, parseKeepRecentTurns, type CompactCommandConfig } from './command.ts';
export { CompactionCoordinator, commitCompaction, compactionGeneration, type CommitResult } from './coordinator.ts';
export { collectSummary, estimateSummaryTokens, SUMMARY_PROGRESS_INTERVAL_MS } from './summary.ts';

export interface CompactionConfig {
  /** Completed turns kept verbatim after the summarized boundary. `/compact [n]` overrides per run. */
  keepRecentTurns: number;
  /** Max JSON chars of messages sent to the summarizer; oldest whole groups are dropped first. */
  maxSourceChars: number;
  /** Tool results longer than this many chars are head/tail capped in projection; 0 disables. */
  maxToolResultChars: number;
  /** Auto-salvage starts above this ratio of the guard limit. */
  triggerRatio: number;
  /** Register the automatic contextCompactor service. */
  auto: boolean;
}

const DEFAULT_CONFIG: CompactionConfig = {
  keepRecentTurns: 4,
  maxSourceChars: 400_000,
  maxToolResultChars: 12_000,
  triggerRatio: 0.85,
  auto: true,
};

const integerField = (plugin: string, config: Record<string, unknown>, key: string, fallback: number): number => {
  const value = configNumber(plugin, config, key, fallback);
  if (!Number.isInteger(value)) throw new HarnessError('config_invalid', `${plugin}: "${key}" must be an integer`);
  return value;
};

export const resolveCompactionConfig = (raw: unknown): CompactionConfig => {
  const config = configObject(COMPACTION_PLUGIN, raw);
  const triggerRatio = configNumber(COMPACTION_PLUGIN, config, 'triggerRatio', DEFAULT_CONFIG.triggerRatio);
  if (triggerRatio <= 0 || triggerRatio > 1) throw new HarnessError('config_invalid', 'compaction: "triggerRatio" must be in (0, 1]');
  const auto = config.auto === undefined ? DEFAULT_CONFIG.auto : config.auto;
  if (typeof auto !== 'boolean') throw new HarnessError('config_invalid', 'compaction: "auto" must be a boolean');
  return {
    keepRecentTurns: integerField(COMPACTION_PLUGIN, config, 'keepRecentTurns', DEFAULT_CONFIG.keepRecentTurns),
    maxSourceChars: integerField(COMPACTION_PLUGIN, config, 'maxSourceChars', DEFAULT_CONFIG.maxSourceChars),
    maxToolResultChars: integerField(COMPACTION_PLUGIN, config, 'maxToolResultChars', DEFAULT_CONFIG.maxToolResultChars),
    triggerRatio,
    auto,
  };
};

export const compactionEventSpec = {
  name: COMPACTION_EVENT,
  // It enters history as the summary user message; the context provider declares the projection.
  modelVisible: true,
  // A profile without this plugin skips the envelope instead of refusing to open the log.
  ignorable: true,
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['version', 'throughSeq', 'summary', 'keepRecentTurns', 'sourceMessages', 'omittedGroups', 'model'],
    properties: {
      version: { const: 1 },
      throughSeq: { type: 'integer', minimum: 0 },
      summary: { type: 'string', minLength: 1 },
      keepRecentTurns: { type: 'integer', minimum: 0 },
      sourceMessages: { type: 'integer', minimum: 0 },
      omittedGroups: { type: 'integer', minimum: 0 },
      model: { type: 'string' },
    },
  },
} as const satisfies PluginEventSpec;

export const compaction = definePlugin<CompactionConfig>({
  name: COMPACTION_PLUGIN,
  provides: ['context', 'contextCompactor'],
  inject: ['commands', 'model', 'tools'],
  events: [compactionEventSpec],
  resolveConfig: resolveCompactionConfig,
  apply(ctx, config) {
    ctx.provide('context', createCompactContext({ maxToolResultChars: config.maxToolResultChars }));
    // Only this projection leaves parts of results out, so it also brings the tool that reads them.
    if (config.maxToolResultChars > 0) ctx.effect(() => ctx.get('tools').register(createReadOutputTool(config.maxToolResultChars)));
    // One coordinator shared by the manual command and automatic salvage so the
    // two paths are mutually exclusive per session and share generation checks.
    const coordinator = new CompactionCoordinator();
    ctx.effect(() => ctx.get('commands').register(createCompactCommand(config, ctx.get('model'), coordinator)));
    // `provides` declares contextCompactor, so a disabled auto mode still gets a noop service:
    // the kernel verifies every declared key was actually provided after apply.
    ctx.provide('contextCompactor', config.auto
      ? createCompactionSalvage(ctx.get('model'), {
        keepRecentTurns: config.keepRecentTurns,
        maxSourceChars: config.maxSourceChars,
        maxToolResultChars: config.maxToolResultChars,
        triggerRatio: config.triggerRatio,
      }, coordinator)
      : { contract: 'context-compactor@1', owner: COMPACTION_PLUGIN, triggerRatio: 0, salvage: async () => false });
  },
});
