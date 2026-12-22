import type { Disposer, ModelProvider, SessionStore } from '@unagent/contracts';
import { runConsolidation } from './consolidation.ts';
import type { MemoryLocalConfig } from './config.ts';
import { runExtraction } from './extraction.ts';
import type { MemoryLocalStore } from './memory-local-store.ts';
import { deriveProject } from './project.ts';

export interface MemorySchedulerDeps {
  store: MemoryLocalStore;
  config: MemoryLocalConfig;
  sessionStore: SessionStore;
  getModel?: () => ModelProvider | undefined;
}

const cooldownElapsed = async (deps: MemorySchedulerDeps, key: string): Promise<boolean> => {
  const last = await deps.store.jobs.get('consolidation', key);
  if (last?.status !== 'done' || !last.finishedAt) return true;
  return Date.now() - Date.parse(last.finishedAt) >= deps.config.cooldownMs;
};

const projectKeysWithData = async (deps: MemorySchedulerDeps): Promise<string[]> => {
  const [records, entries, notes] = await Promise.all([
    deps.store.records.list(),
    deps.store.entries.list(),
    deps.store.notes.list(),
  ]);
  const keys = new Set<string>();
  for (const record of records) if (record.projectKey) keys.add(record.projectKey);
  for (const entry of entries) if (entry.scope === 'project' && entry.projectKey) keys.add(entry.projectKey);
  for (const note of notes) if (note.scope === 'project' && note.projectKey) keys.add(note.projectKey);

  const broadKeys = new Set<string>();
  await Promise.all(records.map(async (record) => {
    if (!record.projectKey) return;
    if (record.projectScopeKind === 'broad') {
      broadKeys.add(record.projectKey);
      return;
    }
    if (record.cwd) {
      const project = await deriveProject(record.cwd).catch(() => undefined);
      if (project?.broad) broadKeys.add(record.projectKey);
    }
  }));

  return [...keys]
    .filter((key) => /^p_[a-f0-9]{16}$/.test(key) && !broadKeys.has(key))
    .sort();
};

/** Opt-in interval scheduler. It is safe by default because config.scheduler.enabled defaults to false. */
export const startMemoryScheduler = (deps: MemorySchedulerDeps): Disposer => {
  if (!deps.config.scheduler.enabled) return () => undefined;
  const controller = new AbortController();
  let running = false;
  const tick = async (): Promise<void> => {
    if (running || controller.signal.aborted || deps.config.mode === 'off') return;
    running = true;
    try {
      const shared = {
        fs: deps.store.fs,
        config: deps.config,
        ...(deps.getModel === undefined ? {} : { model: deps.getModel() }),
        signal: controller.signal,
      };
      if (deps.config.extraction.enabled) {
        await runExtraction({
          sessionStore: deps.sessionStore,
          records: deps.store.records,
          jobs: deps.store.jobs,
          ...shared,
        }, { force: false, manual: false });
      }

      if (deps.config.consolidation.enabled) {
        const createProposals = deps.config.mode === 'assist' || deps.config.mode === 'auto';
        if (await cooldownElapsed(deps, 'user')) {
          await runConsolidation({
            entries: deps.store.entries,
            proposals: deps.store.proposals,
            notes: deps.store.notes,
            records: deps.store.records,
            jobs: deps.store.jobs,
            ...shared,
          }, { scope: 'user' }, { force: false, createProposals, manual: false });
        }
        for (const projectKey of await projectKeysWithData(deps)) {
          const key = `project-${projectKey}`;
          if (!await cooldownElapsed(deps, key)) continue;
          await runConsolidation({
            entries: deps.store.entries,
            proposals: deps.store.proposals,
            notes: deps.store.notes,
            records: deps.store.records,
            jobs: deps.store.jobs,
            ...shared,
          }, { scope: 'project', projectKey }, { force: false, createProposals, manual: false });
        }
      }
    } catch {
      // Scheduler failures are persisted in jobs; never produce timer noise or an unhandled rejection.
    } finally {
      running = false;
    }
  };
  if (deps.config.scheduler.runOnStart) void tick();
  const interval = setInterval(() => void tick(), deps.config.scheduler.intervalMs);
  interval.unref?.();
  return () => {
    controller.abort();
    clearInterval(interval);
  };
};
