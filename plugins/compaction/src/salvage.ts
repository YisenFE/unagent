import {
  estimateRequestTokens,
  type ContextCompactor,
  type ModelProvider,
  type SalvageContext,
} from '@unagent/contracts';
import { COMPACTION_EVENT, latestCompaction, type CompactionPayload } from './project.ts';
import { planSalvage } from './plan.ts';
import { buildSummaryRequest } from './summary.ts';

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

const collectSummary = async (model: ModelProvider, messages: Parameters<typeof buildSummaryRequest>[0], signal: AbortSignal): Promise<string> => {
  let text = '';
  for await (const event of model.stream(buildSummaryRequest(messages), signal)) {
    if (event.type === 'text.delta') text += event.text;
  }
  return text.trim();
};

/**
 * The automatic half of the compaction plugin. The kernel calls `salvage` at
 * the high-water mark; it plans one checkpoint, asks the model for a summary
 * and appends the same `compaction/applied` event /compact writes.
 */
export const createCompactionSalvage = (model: ModelProvider, options: SalvageOptions): ContextCompactor => ({
  contract: 'context-compactor@1',
  owner: 'compaction',
  triggerRatio: options.triggerRatio,
  async salvage(ctx: SalvageContext): Promise<boolean> {
    const ratio = ctx.estimate / ctx.limit;
    const keep = keepForPressure(ratio, options.keepRecentTurns);
    const anchor = latestCompaction(ctx.events);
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

    ctx.report({ phase: 'start', text: `context at ~${Math.round(ratio * 100)}% of limit; compacting ${plan.sourceMessages.length} messages…` });
    ctx.report({ phase: 'summarizing', text: `compacting history through event #${plan.throughSeq} (keeping ${plan.keepRecentTurns} recent turn${plan.keepRecentTurns === 1 ? '' : 's'})…` });

    const summary = await collectSummary(model, plan.sourceMessages, ctx.signal);
    if (summary === '') {
      ctx.report({ phase: 'failed', text: 'compaction model returned an empty summary' });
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
    await ctx.appendEvent(COMPACTION_EVENT, payload);

    // Best-effort post size for the progress line; the kernel re-measures authoritatively.
    const afterEstimate = estimateRequestTokens({ system: '', messages: [{ role: 'user', content: summary }], tools: [] });
    ctx.report({ phase: 'done', text: `compacted older history into a checkpoint (summary ~${afterEstimate} tokens); continuing` });
    return true;
  },
});
