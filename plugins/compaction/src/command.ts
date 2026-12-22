import {
  estimateRequestTokens,
  type CommandContext,
  type CommandDefinition,
  type CommandResult,
  type CompactProgress,
  type ModelProvider,
} from '@unagent/contracts';
import { CompactionCoordinator, commitCompaction } from './coordinator.ts';
import { latestCompaction, type CompactionPayload } from './project.ts';
import { planCompaction, type CompactPlan } from './plan.ts';
import { buildSummaryRequest, collectSummary, estimateSummaryTokens } from './summary.ts';

export interface CompactCommandConfig {
  keepRecentTurns: number;
  maxSourceChars: number;
}

const print = (text: string): CommandResult => ({ actions: [{ type: 'print' as const, text }] });

const report = (ctx: CommandContext, progress: CompactProgress): void => ctx.reportProgress?.(progress);

const errorText = (cause: unknown): string => (cause instanceof Error ? cause.message : String(cause));

/** Parses the optional `[recentTurns]` argument; `null` means a non-integer/negative value. */
export const parseKeepRecentTurns = (args: string, fallback: number): number | null => {
  const trimmed = args.trim();
  if (trimmed === '') return fallback;
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
};

const throughText = (plan: CompactPlan): string =>
  `compacting through event #${plan.throughSeq}; summarizing ${plan.sourceMessages.length} message(s)…`;

/** Streams the summary, reporting observable output; failures are reported then rethrown. */
const collectForCommand = async (
  ctx: CommandContext,
  model: ModelProvider,
  plan: CompactPlan,
  sourceTokens: number,
  text: string,
): Promise<string> => {
  const request = buildSummaryRequest(plan.sourceMessages);
  try {
    return await collectSummary(model, request, ctx.session.signal, (stream) => {
      report(ctx, { phase: 'summarizing', text, sourceTokens, outputTokens: stream.outputTokens });
    });
  } catch (cause) {
    report(ctx, { phase: 'failed', text: `compaction failed: ${errorText(cause)}`, sourceTokens });
    throw cause;
  }
};

/** The lock-protected plan → summarize → generation-check → append critical section. */
const runLocked = async (
  ctx: CommandContext,
  config: CompactCommandConfig,
  model: ModelProvider,
  keepRecentTurns: number,
): Promise<CommandResult> => {
  const events = ctx.session.events();
  const anchor = latestCompaction(events);
  const baseGeneration = anchor?.seq ?? 0;
  const plan = planCompaction(events, anchor, { keepRecentTurns, maxSourceChars: config.maxSourceChars });
  if (plan === null) {
    return print(`nothing to compact: need at least one completed turn older than the ${keepRecentTurns} most recent turn(s)`);
  }

  const text = throughText(plan);
  const sourceTokens = estimateRequestTokens(buildSummaryRequest(plan.sourceMessages));
  report(ctx, { phase: 'start', text, sourceTokens });
  report(ctx, { phase: 'summarizing', text, sourceTokens });

  const summary = await collectForCommand(ctx, model, plan, sourceTokens, text);
  if (summary === '') {
    report(ctx, { phase: 'failed', text: 'compaction model returned an empty summary; log unchanged', sourceTokens, outputTokens: 0 });
    return print('compaction cancelled: the model returned an empty summary; log unchanged');
  }

  const payload: CompactionPayload = {
    version: 1,
    throughSeq: plan.throughSeq,
    summary,
    keepRecentTurns,
    sourceMessages: plan.sourceMessages.length,
    omittedGroups: plan.omittedGroups,
    model: model.displayName ?? model.id,
  };
  const commit = await commitCompaction({
    events,
    baseGeneration,
    appendEvent: (name, value) => ctx.session.appendEvent(name, value),
    payload,
  });
  if (!commit.committed) {
    report(ctx, { phase: 'skipped', text: 'another compaction was committed first; its checkpoint is already current', sourceTokens });
    return print('compaction skipped: another compaction finished while this one was summarizing; the newer checkpoint is current');
  }

  report(ctx, { phase: 'done', text: `compacted through event #${plan.throughSeq}`, sourceTokens, outputTokens: estimateSummaryTokens(summary) });
  const dropped = plan.omittedGroups > 0
    ? `; ${plan.omittedGroups} oldest source group(s) skipped to fit the summarizer budget`
    : '';
  return print(`compacted through event #${plan.throughSeq}; kept the latest ${keepRecentTurns} completed turn(s) verbatim${dropped}`);
};

export const createCompactCommand = (
  config: CompactCommandConfig,
  model: ModelProvider,
  coordinator: CompactionCoordinator = new CompactionCoordinator(),
): CommandDefinition => ({
  name: 'compact',
  description: 'Summarize older completed turns into a logged compaction checkpoint',
  argumentHint: '[recentTurns]',
  selection: 'run',
  async run(ctx) {
    const keepRecentTurns = parseKeepRecentTurns(ctx.args, config.keepRecentTurns);
    if (keepRecentTurns === null) {
      return print('usage: /compact [recentTurns] — non-negative integer, e.g. /compact 4');
    }
    // Serialize against automatic salvage for this session; both plan from the
    // latest anchor and the generation guard rejects a stale commit.
    return coordinator.run(ctx.sessionId, () => runLocked(ctx, config, model, keepRecentTurns));
  },
});
