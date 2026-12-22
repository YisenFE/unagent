import {
  estimateRequestTokens,
  type ContextCompactor,
  type ModelProvider,
  type SalvageContext,
} from '@unagent/contracts';
import { CompactionCoordinator, commitCompaction } from './coordinator.ts';
import { latestCompaction, type CompactionPayload } from './project.ts';
import { planSalvage } from './plan.ts';
import { buildSummaryRequest, collectSummary, estimateSummaryTokens } from './summary.ts';

export interface SalvageOptions {
  /** Normal number of recent completed turns to keep at the high-water mark. */
  keepRecentTurns: number;
  maxSourceChars: number;
  /** Tool-result cap of the context projection, so planning measures what the model will see. */
  maxToolResultChars: number;
  triggerRatio: number;
}

/** History left verbatim should fill at most this share of the limit, so a long turn is not compacted again right away. */
const TARGET_RATIO = 0.4;
/** Source characters per token of the limit: about 3/4 of the window, which leaves room for the summary itself. */
const SOURCE_CHARS_PER_TOKEN = 3;

/** Chooses a more aggressive tail as the estimate gets closer to the hard limit. */
export const keepForPressure = (ratio: number, normalKeep: number): number => {
  if (ratio >= 0.97) return 0;
  if (ratio >= 0.9) return 1;
  if (ratio >= 0.8) return Math.min(2, normalKeep);
  return normalKeep;
};

/**
 * The automatic half of the compaction plugin. The kernel calls `salvage` at
 * the high-water mark; it plans one checkpoint, asks the model for a summary
 * and appends the same `compaction/applied` event /compact writes. Runs for a
 * session are serialized with manual `/compact` via the shared coordinator.
 */
export const createCompactionSalvage = (
  model: ModelProvider,
  options: SalvageOptions,
  coordinator: CompactionCoordinator = new CompactionCoordinator(),
): ContextCompactor => ({
  contract: 'context-compactor@1',
  owner: 'compaction',
  triggerRatio: options.triggerRatio,
  async salvage(ctx: SalvageContext): Promise<boolean> {
    return coordinator.run(ctx.sessionId, async () => {
      const ratio = ctx.estimate / ctx.limit;
      const keep = keepForPressure(ratio, options.keepRecentTurns);
      // Read the anchor inside the lock: a manual /compact may have committed
      // while this salvage waited its turn.
      const anchor = latestCompaction(ctx.events);
      const baseGeneration = anchor?.seq ?? 0;
      const windowChars = ctx.limit * SOURCE_CHARS_PER_TOKEN;
      const plan = planSalvage(ctx.events, anchor, {
        keepRecentTurns: keep,
        maxSourceChars: options.maxSourceChars <= 0 ? windowChars : Math.min(options.maxSourceChars, windowChars),
        targetTokens: ctx.limit * TARGET_RATIO,
        maxToolResultChars: options.maxToolResultChars,
      });
      if (plan === null) {
        ctx.report({ phase: 'skipped', text: 'context limit near, but no finished turn or step is old enough to compact' });
        return false;
      }

      const request = buildSummaryRequest(plan.sourceMessages);
      const sourceTokens = estimateRequestTokens(request);
      const throughText = `compacting history through event #${plan.throughSeq} (keeping ${plan.keepRecentTurns} recent turn${plan.keepRecentTurns === 1 ? '' : 's'})…`;
      ctx.report({ phase: 'start', text: `context at ~${Math.round(ratio * 100)}% of limit; compacting ${plan.sourceMessages.length} messages…`, sourceTokens });
      ctx.report({ phase: 'summarizing', text: throughText, sourceTokens });

      // Stream errors propagate to the kernel's trySalvage, which reports a
      // failed progress event and decides whether the turn can continue.
      const summary = await collectSummary(model, request, ctx.signal, (progress) => {
        ctx.report({ phase: 'summarizing', text: throughText, sourceTokens, outputTokens: progress.outputTokens });
      });
      if (summary === '') {
        ctx.report({ phase: 'failed', text: 'compaction model returned an empty summary', sourceTokens, outputTokens: 0 });
        return false;
      }

      const payload: CompactionPayload = {
        version: 1,
        throughSeq: plan.throughSeq,
        summary,
        keepRecentTurns: plan.keepRecentTurns,
        sourceMessages: plan.sourceMessages.length,
        omittedGroups: plan.omittedGroups,
        model: model.displayName ?? model.id,
      };
      const commit = await commitCompaction({
        events: ctx.events,
        baseGeneration,
        appendEvent: ctx.appendEvent,
        payload,
      });
      if (!commit.committed) {
        ctx.report({ phase: 'skipped', text: 'another compaction was committed first; keeping its checkpoint', sourceTokens });
        return false;
      }

      // Best-effort post size for the progress line; the kernel re-measures authoritatively.
      const afterEstimate = estimateRequestTokens({ system: '', messages: [{ role: 'user', content: summary }], tools: [] });
      ctx.report({
        phase: 'done',
        text: `compacted older history into a checkpoint (summary ~${afterEstimate} tokens); continuing`,
        sourceTokens,
        outputTokens: estimateSummaryTokens(summary),
      });
      return true;
    });
  },
});
