import { MemorySessionStore } from '@unagent/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveMemoryLocalConfig } from '../src/config.ts';
import { MemoryLocalStore } from '../src/memory-local-store.ts';
import { startMemoryScheduler } from '../src/scheduler.ts';
import { removeDir, tempDir } from './helpers.ts';

const dirs: string[] = [];
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

afterEach(async () => {
  await Promise.all(dirs.splice(0).map(removeDir));
});

describe('memory scheduler', () => {
  it('runs user consolidation and one consolidation target per project', async () => {
    const dir = await tempDir('memory-scheduler-');
    dirs.push(dir);
    const projectKey = 'p_aaaaaaaaaaaaaaaa';
    const config = resolveMemoryLocalConfig({
      dir,
      scheduler: { enabled: true, runOnStart: true, intervalMs: 600_000 },
      extraction: { enabled: false },
      consolidation: { enabled: true },
    });
    const store = await MemoryLocalStore.open(config);
    await store.entries.create({
      scope: 'project',
      projectKey,
      title: 'Scheduler project fact',
      body: 'scheduler isolates this project summary',
    });
    const dispose = startMemoryScheduler({ store, config, sessionStore: new MemorySessionStore() });
    try {
      const deadline = Date.now() + 10_000;
      let userDone = false;
      let projectDone = false;
      while (Date.now() < deadline && (!userDone || !projectDone)) {
        const [userJob, projectJob] = await Promise.all([
          store.jobs.get('consolidation', 'user'),
          store.jobs.get('consolidation', `project-${projectKey}`),
        ]);
        userDone = userJob?.status === 'done';
        projectDone = projectJob?.status === 'done';
        if (!userDone || !projectDone) await sleep(50);
      }
      expect(userDone).toBe(true);
      expect(projectDone).toBe(true);
      expect(await store.fs.exists(['USER_SUMMARY.md'])).toBe(true);
      expect(await store.fs.exists(['projects', projectKey, 'PROJECT_SUMMARY.md'])).toBe(true);
    } finally {
      dispose();
    }
  });
});
