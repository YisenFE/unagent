import { FakeModel, say } from '@unagent/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { runConsolidation, type ConsolidationDeps } from '../src/consolidation.ts';
import { resolveMemoryLocalConfig } from '../src/config.ts';
import { serializeMarkdown } from '../src/frontmatter.ts';
import { MemoryLocalStore } from '../src/memory-local-store.ts';
import { deriveProject } from '../src/project.ts';
import type { ExtractionRecord } from '../src/types.ts';
import { removeDir, tempDir } from './helpers.ts';

const dirs: string[] = [];

const setup = async () => {
  const cwdA = await tempDir('memory-iso-a-');
  const cwdB = await tempDir('memory-iso-b-');
  const dataDir = await tempDir('memory-iso-data-');
  dirs.push(cwdA, cwdB, dataDir);
  const [projectA, projectB] = await Promise.all([deriveProject(cwdA), deriveProject(cwdB)]);
  const config = resolveMemoryLocalConfig({ dir: dataDir });
  const store = await MemoryLocalStore.open(config);
  const deps: ConsolidationDeps = {
    fs: store.fs,
    config,
    entries: store.entries,
    proposals: store.proposals,
    notes: store.notes,
    records: store.records,
    jobs: store.jobs,
    model: new FakeModel(),
  };
  return { cwdA, cwdB, projectA, projectB, config, store, deps };
};

afterEach(async () => {
  await Promise.all(dirs.splice(0).map(removeDir));
});

const record = (partial: Partial<ExtractionRecord> & Pick<ExtractionRecord, 'id' | 'sessionId' | 'projectKey'>): ExtractionRecord => ({
  schemaVersion: 1,
  createdAt: new Date().toISOString(),
  summary: 'summary',
  transcript: 'transcript',
  keywords: [],
  tags: [],
  preferences: [],
  facts: [],
  redactionApplied: false,
  ...partial,
});

describe('consolidation project isolation', () => {
  it('does not move project A facts into user summary or project B summary', async () => {
    const fixture = await setup();
    const keyA = fixture.projectA.projectKey;
    const keyB = fixture.projectB.projectKey;

    await fixture.store.entries.create({
      scope: 'project',
      projectKey: keyA,
      title: 'ALPHA_PROJECT_ENTRY',
      body: 'ALPHA_ENTRY_FACT must stay in A',
    });
    await fixture.store.records.write(record({
      id: 'rec_alpha',
      sessionId: 'sess_alpha',
      projectKey: keyA,
      summary: 'ALPHA_RECORD_SUMMARY deploy topology',
      facts: ['ALPHA_RECORD_FACT'],
      preferences: ['RECURRING_PREFERENCE_X'],
    }));
    await fixture.store.notes.save('ALPHA_PROJECT_NOTE', { scope: 'project', projectKey: keyA });
    await fixture.store.fs.writeAtomic(
      ['notes', 'legacy-global.md'],
      serializeMarkdown({
        schemaVersion: 1,
        id: 'note_legacy_global',
        kind: 'memory-note',
        createdAt: new Date().toISOString(),
      }, 'LEGACY_GLOBAL_NOTE should remain eligible for user summary'),
    );

    const projectA = await runConsolidation(fixture.deps, { scope: 'project', projectKey: keyA }, { force: true, manual: true, createProposals: false });
    expect(projectA.status).toBe('completed');
    const summaryA = await fixture.store.fs.readText(['projects', keyA, 'PROJECT_SUMMARY.md']);
    expect(summaryA).toContain('ALPHA_PROJECT_ENTRY');
    expect(summaryA).toContain('ALPHA_RECORD_SUMMARY');
    expect(summaryA).toContain('ALPHA_PROJECT_NOTE');

    const userFirst = await runConsolidation(fixture.deps, { scope: 'user' }, { force: true, manual: true, createProposals: false });
    expect(userFirst.status).toBe('completed');
    let userSummary = await fixture.store.fs.readText(['USER_SUMMARY.md']);
    expect(userSummary).not.toContain('ALPHA_PROJECT_ENTRY');
    expect(userSummary).not.toContain('ALPHA_ENTRY_FACT');
    expect(userSummary).not.toContain('ALPHA_RECORD_SUMMARY');
    expect(userSummary).not.toContain('ALPHA_RECORD_FACT');
    expect(userSummary).not.toContain('ALPHA_PROJECT_NOTE');
    expect(userSummary).toContain('LEGACY_GLOBAL_NOTE');
    expect(userSummary).not.toContain('RECURRING_PREFERENCE_X');

    await fixture.store.records.write(record({
      id: 'rec_beta',
      sessionId: 'sess_beta',
      projectKey: keyB,
      summary: 'B only record',
      preferences: ['RECURRING_PREFERENCE_X'],
    }));
    const projectB = await runConsolidation(fixture.deps, { scope: 'project', projectKey: keyB }, { force: true, manual: true, createProposals: false });
    expect(projectB.status).toBe('completed');
    const summaryB = await fixture.store.fs.readText(['projects', keyB, 'PROJECT_SUMMARY.md']);
    expect(summaryB).not.toContain('ALPHA_');
    expect(summaryB).toContain('B only record');

    await runConsolidation(fixture.deps, { scope: 'user' }, { force: true, manual: true, createProposals: false });
    userSummary = await fixture.store.fs.readText(['USER_SUMMARY.md']);
    expect(userSummary).toContain('RECURRING_PREFERENCE_X');
    expect(userSummary).not.toContain('ALPHA_');
  });
});

describe('consolidation redaction', () => {
  it('redacts deterministic user summaries before writing them', async () => {
    const fixture = await setup();
    await fixture.store.entries.create({
      scope: 'user',
      title: 'Secret setup',
      body: 'Use api_key: test-dummy-000000000000000000 for the service',
    });
    const outcome = await runConsolidation(fixture.deps, { scope: 'user' }, { force: true, manual: true, createProposals: false });
    expect(outcome).toMatchObject({ status: 'completed', fallback: true });
    const summary = await fixture.store.fs.readText(['USER_SUMMARY.md']);
    expect(summary).toContain('[REDACTED]');
    expect(summary).not.toContain('test-dummy-000000000000000000');
  });

  it('redacts model-generated summaries and proposal drafts before persistence', async () => {
    const fixture = await setup();
    const secret = 'sk-test-dummy-000000000000000000';
    fixture.deps.model = new FakeModel([say(JSON.stringify({
      userSummary: `Remember token ${secret}`,
      proposals: [{
        type: 'create',
        title: `Proposal ${secret}`,
        reason: `reason ${secret}`,
        entry: { scope: 'user', title: `Entry ${secret}`, body: `body ${secret}`, tags: [`tag-${secret}`] },
      }],
    }))]);
    const outcome = await runConsolidation(fixture.deps, { scope: 'user' }, { force: true, manual: true });
    expect(outcome.status).toBe('completed');
    const summary = await fixture.store.fs.readText(['USER_SUMMARY.md']);
    expect(summary).not.toContain(secret);
    const pending = await fixture.store.proposals.listPending();
    expect(pending).toHaveLength(1);
    expect(JSON.stringify(pending)).not.toContain(secret);
    expect(JSON.stringify(pending)).toContain('[REDACTED_TOKEN]');
  });
});
