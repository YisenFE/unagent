import type { ModelProvider, SessionStore } from '@unagent/contracts';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveMemoryLocalConfig } from '../src/config.ts';
import { extractSession } from '../src/extraction.ts';
import { MemoryLocalStore } from '../src/memory-local-store.ts';
import type { SessionEvent } from '@unagent/contracts';

const dirs: string[] = [];

const makeSessionStore = (cwd: string): SessionStore => {
  const events: SessionEvent[] = [
    { seq: 1, at: 1, sessionId: 'sess_gate' as never, type: 'session/created', profile: 'test', cwd },
    { seq: 2, at: 2, sessionId: 'sess_gate' as never, type: 'input/accepted', inputId: 'in_1' as never, text: '帮我改个配置', source: 'local' },
  ];
  return {
    open: async () => ({
      load: async () => ({ events }),
      close: async () => undefined,
    }),
  } as unknown as SessionStore;
};

const makeModel = (payload: unknown): ModelProvider => ({
  stream: async function* () {
    yield { type: 'text.delta', text: JSON.stringify(payload) };
  },
}) as unknown as ModelProvider;

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('extraction quality gate', () => {
  it('does not persist background no-op extractions', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'memory-gate-'));
    dirs.push(dir);
    const config = resolveMemoryLocalConfig({ dir });
    const store = await MemoryLocalStore.open(config);
    const deps = {
      sessionStore: makeSessionStore(dir),
      records: store.records,
      jobs: store.jobs,
      fs: store.fs,
      config,
      model: makeModel({ decision: 'discard', summary: '', facts: [], preferences: [] }),
    };

    const outcome = await extractSession(deps, 'sess_gate', true, false);
    expect(outcome.status).toBe('skipped');
    if (outcome.status === 'skipped') expect(outcome.reason).toContain('durable memory');
    expect(await store.records.get('sess_gate')).toBeNull();
  });

  it('keeps manual extraction for inspection but marks it discarded', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'memory-gate-manual-'));
    dirs.push(dir);
    const config = resolveMemoryLocalConfig({ dir });
    const store = await MemoryLocalStore.open(config);
    const deps = {
      sessionStore: makeSessionStore(dir),
      records: store.records,
      jobs: store.jobs,
      fs: store.fs,
      config,
      model: makeModel({ decision: 'discard', summary: '', facts: [], preferences: [] }),
    };

    const outcome = await extractSession(deps, 'sess_gate', true, true);
    expect(outcome.status).toBe('completed');
    const record = await store.records.get('sess_gate');
    expect(record?.quality?.eligible).toBe(false);
  });

  it('persists high-confidence durable extraction', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'memory-gate-store-'));
    dirs.push(dir);
    const config = resolveMemoryLocalConfig({ dir });
    const store = await MemoryLocalStore.open(config);
    const deps = {
      sessionStore: makeSessionStore(dir),
      records: store.records,
      jobs: store.jobs,
      fs: store.fs,
      config,
      model: makeModel({
        decision: 'store',
        summary: 'User requires explicit approval before implementation.',
        preferences: ['Wait for explicit implementation approval.'],
        confidence: 0.9,
        outcome: 'success',
        stability: 'stable',
      }),
    };

    const outcome = await extractSession(deps, 'sess_gate', true, false);
    expect(outcome.status).toBe('completed');
    const record = await store.records.get('sess_gate');
    expect(record?.quality?.eligible).toBe(true);
    expect(record?.quality?.confidence).toBe(0.9);
  });
});
