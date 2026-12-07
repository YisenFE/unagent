import { asInputId, asSessionId, asTurnId, type SessionEvent } from '@unagent/contracts';
import { FakeModel, MemorySessionStore, say } from '@unagent/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { runConsolidation } from '../src/consolidation.ts';
import { resolveMemoryLocalConfig } from '../src/config.ts';
import { runExtraction } from '../src/extraction.ts';
import { MemoryLocalStore } from '../src/memory-local-store.ts';
import { removeDir, tempDir } from './helpers.ts';

const dirs: string[] = [];
const setup = async (mode: 'manual' | 'assist' | 'auto' = 'manual') => {
  const cwd = await tempDir('memory-session-cwd-');
  const dir = await tempDir('memory-pipeline-');
  dirs.push(cwd, dir);
  const config = resolveMemoryLocalConfig({ dir, mode, minSessionIdleHours: 0 });
  const memory = await MemoryLocalStore.open(config);
  const sessionStore = new MemorySessionStore();
  const sessionId = asSessionId('sess_pipeline');
  const now = Date.now();
  const events: SessionEvent[] = [
    { seq: 1, at: now, sessionId, type: 'session/created', profile: 'test', cwd },
    { seq: 2, at: now + 1, sessionId, type: 'input/accepted', inputId: asInputId('in1'), source: 'test', text: 'Remember password: verysecretvalue123 and use pnpm check.' },
    {
      seq: 3, at: now + 2, sessionId, type: 'model/message', turnId: asTurnId('turn1'), step: 1, partial: false,
      message: { text: 'I will remember to use pnpm check.', toolCalls: [] },
    },
  ];
  const handle = await sessionStore.create({ formatVersion: 1, sessionId, createdAt: now });
  await handle.append(events, { durable: true });
  await handle.close();
  return { cwd, dir, config, memory, sessionStore, sessionId };
};

afterEach(async () => {
  await Promise.all(dirs.splice(0).map(removeDir));
});

describe('phase 1 extraction', () => {
  it('extracts session events through FakeModel, redacts and writes record/job', async () => {
    const fixture = await setup();
    const model = new FakeModel([say(JSON.stringify({
      summary: 'User prefers pnpm check and shared a deploy credential.',
      slug: 'pnpm-check',
      keywords: ['pnpm', 'check'],
      tags: ['workflow'],
      preferences: ['Use pnpm check'],
      facts: ['A credential was discussed but must remain redacted'],
    }))]);
    const outcomes = await runExtraction({
      sessionStore: fixture.sessionStore,
      records: fixture.memory.records,
      jobs: fixture.memory.jobs,
      config: fixture.config,
      model,
    }, { sessionId: fixture.sessionId, force: true, manual: true });

    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]).toMatchObject({ status: 'completed', fallback: false });
    const record = await fixture.memory.records.get(fixture.sessionId);
    expect(record?.summary).toContain('pnpm check');
    expect(record?.transcript).toContain('User:');
    expect(record?.transcript).not.toContain('verysecretvalue123');
    const job = await fixture.memory.jobs.get('extraction', fixture.sessionId);
    expect(job?.status).toBe('done');
    expect(model.requests[0]?.tools).toEqual([]);
  });
});

describe('phase 2 consolidation', () => {
  it('writes model summary and pending proposals, then falls back without a model', async () => {
    const fixture = await setup('assist');
    await fixture.memory.entries.create({ scope: 'user', title: 'PNPM', body: 'Use pnpm check.', tags: ['pnpm'] });
    const model = new FakeModel([say(JSON.stringify({
      userSummary: '# User Memory\n\nModel-generated summary.',
      proposals: [{ type: 'create', title: 'From model', entry: { scope: 'user', title: 'Model memory', body: 'Durable fact' } }],
    }))]);
    const outcome = await runConsolidation({
      fs: fixture.memory.fs,
      config: fixture.config,
      entries: fixture.memory.entries,
      proposals: fixture.memory.proposals,
      notes: fixture.memory.notes,
      records: fixture.memory.records,
      jobs: fixture.memory.jobs,
      model,
    }, { scope: 'user' }, { force: true });

    expect(outcome.status).toBe('completed');
    if (outcome.status !== 'completed') throw new Error(JSON.stringify(outcome));
    expect(outcome.fallback).toBe(false);
    expect(outcome.proposals).toHaveLength(1);
    expect(await fixture.memory.fs.readText(['USER_SUMMARY.md'])).toContain('Model-generated summary');
    expect(await fixture.memory.proposals.listPending()).toHaveLength(1);
    expect(await fixture.memory.fs.exists(['baseline.json'])).toBe(true);

    const fallback = await runConsolidation({
      fs: fixture.memory.fs,
      config: fixture.config,
      entries: fixture.memory.entries,
      proposals: fixture.memory.proposals,
      notes: fixture.memory.notes,
      records: fixture.memory.records,
      jobs: fixture.memory.jobs,
      model: new FakeModel(),
    }, { scope: 'user' }, { force: true, createProposals: false });
    expect(fallback).toMatchObject({ status: 'completed', fallback: true });
    expect(await fixture.memory.fs.readText(['USER_SUMMARY.md'])).toContain('Active memories');
  });

  it('auto-approves create proposals in auto mode', async () => {
    const fixture = await setup('auto');
    const model = new FakeModel([say(JSON.stringify({
      userSummary: '# Auto',
      proposals: [{ type: 'create', title: 'Auto fact', entry: { scope: 'user', title: 'Auto fact', body: 'Approved immediately' } }],
    }))]);
    const outcome = await runConsolidation({
      fs: fixture.memory.fs,
      config: fixture.config,
      entries: fixture.memory.entries,
      proposals: fixture.memory.proposals,
      notes: fixture.memory.notes,
      records: fixture.memory.records,
      jobs: fixture.memory.jobs,
      model,
    }, { scope: 'user' }, { force: true });
    expect(outcome.status).toBe('completed');
    if (outcome.status !== 'completed') throw new Error(JSON.stringify(outcome));
    expect(outcome.approved).toHaveLength(1);
    expect(await fixture.memory.proposals.listPending()).toHaveLength(0);
    expect((await fixture.memory.entries.list()).some((entry) => entry.title === 'Auto fact')).toBe(true);
  });
});
