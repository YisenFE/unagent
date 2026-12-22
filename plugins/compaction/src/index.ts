import {
  configNumber,
  configObject,
  definePlugin,
  HarnessError,
  type CommandDefinition,
  type ModelProvider,
  type PluginEventSpec,
} from '@unagent/contracts';
import { COMPACTION_EVENT, COMPACTION_PLUGIN, createCompactContext, latestCompaction, type CompactionPayload } from './project.ts';
import { planCompaction } from './plan.ts';
import { buildSummaryRequest } from './summary.ts';
import { createCompactionSalvage } from './salvage.ts';

export { COMPACTION_EVENT, COMPACTION_PLUGIN, latestCompaction, projectHistory, createProjectHistory, capToolMessages, summaryMessage, type CompactionAnchor, type CompactionPayload, type ProjectOptions } from './project.ts';
export { planCompaction, planSalvage, groupMessages, type CompactPlan } from './plan.ts';
export { createCompactionSalvage, keepForPressure } from './salvage.ts';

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

const print = (text: string) => ({ actions: [{ type: 'print' as const, text }] });

/** Collects the summarizer's text deltas; aborts with the command handle. */
const summarize = async (model: ModelProvider, payload: Parameters<typeof buildSummaryRequest>[0], signal: AbortSignal): Promise<string> => {
  let text = '';
  for await (const event of model.stream(buildSummaryRequest(payload), signal)) {
    if (event.type === 'text.delta') text += event.text;
  }
  return text.trim();
};

export const createCompactCommand = (config: CompactionConfig, model: ModelProvider): CommandDefinition => ({
  name: 'compact',
  description: 'Summarize older completed turns into a logged compaction checkpoint',
  argumentHint: '[recentTurns]',
  selection: 'run',
  async run(ctx) {
    const parsed = Number.parseInt(ctx.args.trim(), 10);
    const keepRecentTurns = ctx.args.trim() === ''
      ? config.keepRecentTurns
      : Number.isInteger(parsed) && parsed >= 0
        ? parsed
        : Number.NaN;
    if (Number.isNaN(keepRecentTurns)) return print('usage: /compact [recentTurns] — non-negative integer, e.g. /compact 4');

    const events = ctx.session.events();
    const anchor = latestCompaction(events);
    const plan = planCompaction(events, anchor, { keepRecentTurns, maxSourceChars: config.maxSourceChars });
    if (plan === null) {
      return print(`nothing to compact: need at least one completed turn older than the ${keepRecentTurns} most recent turn(s)`);
    }

    const summary = await summarize(model, plan.sourceMessages, ctx.session.signal);
    if (summary === '') return print('compaction cancelled: the model returned an empty summary; log unchanged');

    const payload: CompactionPayload = {
      version: 1,
      throughSeq: plan.throughSeq,
      summary,
      keepRecentTurns,
      sourceMessages: plan.sourceMessages.length,
      omittedGroups: plan.omittedGroups,
      model: model.displayName ?? model.id,
    };
    await ctx.session.appendEvent(COMPACTION_EVENT, payload);
    const dropped = plan.omittedGroups > 0 ? `; ${plan.omittedGroups} oldest source group(s) skipped to fit the summarizer budget` : '';
    return print(`compacted through event #${plan.throughSeq}; kept the latest ${keepRecentTurns} completed turn(s) verbatim${dropped}`);
  },
});

export const compaction = definePlugin<CompactionConfig>({
  name: COMPACTION_PLUGIN,
  provides: ['context', 'contextCompactor'],
  inject: ['commands', 'model'],
  events: [compactionEventSpec],
  resolveConfig: resolveCompactionConfig,
  apply(ctx, config) {
    ctx.provide('context', createCompactContext({ maxToolResultChars: config.maxToolResultChars }));
    ctx.effect(() => ctx.get('commands').register(createCompactCommand(config, ctx.get('model'))));
    // `provides` declares contextCompactor, so a disabled auto mode still gets a noop service:
    // the kernel verifies every declared key was actually provided after apply.
    ctx.provide('contextCompactor', config.auto
      ? createCompactionSalvage(ctx.get('model'), {
        keepRecentTurns: config.keepRecentTurns,
        maxSourceChars: config.maxSourceChars,
        maxToolResultChars: config.maxToolResultChars,
        triggerRatio: config.triggerRatio,
      })
      : { contract: 'context-compactor@1', owner: COMPACTION_PLUGIN, triggerRatio: 0, salvage: async () => false });
  },
});
