import { runConsolidation, type ConsolidateTarget } from './consolidation.ts';
import { commandProject } from './command-project.ts';
import { formatJob, print } from './command-support.ts';
import type { MemoryAction, MemoryCommandDeps } from './command-types.ts';
import { runExtraction } from './extraction.ts';
import { withFileLock } from './locks.ts';

export const pipelineActions = (deps: MemoryCommandDeps): Record<string, MemoryAction> => ({
  extract: async (parsed, ctx) => {
    const sessionId = parsed.positional[0];
    const outcomes = await runExtraction({
      sessionStore: deps.sessionStore,
      records: deps.store.records,
      jobs: deps.store.jobs,
      fs: deps.store.fs,
      config: deps.config,
      ...(deps.getModel === undefined ? {} : { model: deps.getModel() }),
      signal: ctx.session.signal,
    }, {
      ...(sessionId === undefined ? {} : { sessionId }),
      ...(parsed.recent === undefined ? {} : { recent: parsed.recent }),
      force: true,
      manual: true,
    });
    if (outcomes.length === 0) return print('No eligible sessions. Sessions must be old and idle enough; pass a session id or --recent N to force.');
    return print(outcomes.map((outcome) => {
      if (outcome.status === 'completed') return `extracted ${outcome.sessionId} -> ${outcome.record.id}${outcome.fallback ? ' (deterministic fallback)' : ''}`;
      if (outcome.status === 'skipped') return `skipped ${outcome.sessionId}: ${outcome.reason}`;
      return `error ${outcome.sessionId}: ${outcome.error}`;
    }).join('\n'));
  },

  consolidate: async (parsed, ctx) => {
    const requested = parsed.positional[0]?.toLowerCase();
    let target: ConsolidateTarget;
    if (requested === 'user' || parsed.user) {
      target = { scope: 'user' };
    } else if (requested === 'project' || parsed.project) {
      const { project } = await commandProject(ctx);
      target = { scope: 'project', projectKey: project.projectKey, projectName: project.projectName };
    } else {
      const { project } = await commandProject(ctx);
      target = { scope: 'all', projectKey: project.projectKey, projectName: project.projectName };
    }
    const outcome = await runConsolidation({
      fs: deps.store.fs,
      config: deps.config,
      entries: deps.store.entries,
      proposals: deps.store.proposals,
      notes: deps.store.notes,
      records: deps.store.records,
      jobs: deps.store.jobs,
      ...(deps.getModel === undefined ? {} : { model: deps.getModel() }),
      signal: ctx.session.signal,
    }, target, { force: true, createProposals: true, manual: true });
    if (outcome.status === 'skipped') return print(`memory consolidation skipped: ${outcome.reason}`);
    if (outcome.status === 'error') return print(`memory consolidation error: ${outcome.error}`);
    return print([
      `consolidation completed (${outcome.fallback ? 'deterministic fallback' : 'model JSON'})`,
      `wrote: ${outcome.wrote.join(', ') || 'nothing'}`,
      `proposals: ${outcome.proposals.length}; auto-approved: ${outcome.approved.length}`,
      `diff: +${outcome.diff.added.length} ~${outcome.diff.modified.length} -${outcome.diff.deleted.length}`,
    ].join('\n'));
  },

  jobs: async () => {
    const jobs = await deps.store.jobs.list();
    if (jobs.length === 0) return print('No memory jobs.');
    return print(jobs.map(formatJob).join('\n'));
  },

  reset: async (parsed) => {
    if (!parsed.yes) return print('This deletes all entries, summaries, proposals, notes, records, jobs and baselines under the memory dir.\nRe-run: /memory reset --yes');
    const errors: string[] = [];
    try {
      return await withFileLock(deps.store.fs, 'maintenance', async () => {
        let tempFiles = 0;
        try {
          tempFiles = (await deps.store.fs.cleanupTempFiles()).length;
        } catch (error) {
          errors.push(`temp cleanup: ${error instanceof Error ? error.message : String(error)}`);
        }
        // Do not remove locks/ while this maintenance lock is alive.
        const trees = [['entries'], ['proposals'], ['notes'], ['records'], ['jobs'], ['projects']] as const;
        for (const parts of trees) {
          try {
            await deps.store.fs.rmTree([...parts]);
          } catch (error) {
            errors.push(`${parts.join('/')}: ${error instanceof Error ? error.message : String(error)}`);
          }
        }
        for (const file of ['INDEX.md', 'USER_SUMMARY.md', 'baseline.json']) {
          try {
            await deps.store.fs.remove([file]);
          } catch (error) {
            errors.push(`${file}: ${error instanceof Error ? error.message : String(error)}`);
          }
        }
        try {
          await deps.store.entries.rebuildIndex();
        } catch (error) {
          errors.push(`INDEX.md: ${error instanceof Error ? error.message : String(error)}`);
        }
        if (errors.length > 0) {
          return print([
            `memory reset finished with ${errors.length} error(s); treat result as partial:`,
            ...errors.map((message) => `- ${message}`),
          ].join('\n'));
        }
        return print(`Memory-local store reset (${tempFiles} temporary file(s) cleaned). Settings and mode defaults are unchanged in configuration.`);
      }, deps.config.leaseMs);
    } catch (error) {
      return print(`memory reset failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  },
});
