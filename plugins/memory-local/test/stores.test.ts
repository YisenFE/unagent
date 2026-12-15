import { afterEach, describe, expect, it } from 'vitest';
import { resolveMemoryLocalConfig } from '../src/config.ts';
import { JobStore } from '../src/job-store.ts';
import { MemoryLocalStore } from '../src/memory-local-store.ts';
import { SafeFs } from '../src/safe-fs.ts';
import { redactSecrets } from '../src/text-utils.ts';
import { removeDir, tempDir } from './helpers.ts';

const dirs: string[] = [];
const setup = async () => {
  const dir = await tempDir('memory-stores-');
  dirs.push(dir);
  const config = resolveMemoryLocalConfig({ dir });
  const memory = await MemoryLocalStore.open(config);
  return { dir, config, memory };
};

afterEach(async () => {
  await Promise.all(dirs.splice(0).map(removeDir));
});

describe('ProposalStore', () => {
  it('approves create proposals and rejects others with reasons', async () => {
    const { memory } = await setup();
    const create = await memory.proposals.create({
      type: 'create',
      title: 'Use Vitest',
      reason: 'observed repeatedly',
      entry: { scope: 'user', title: 'Vitest command', body: 'Run pnpm vitest run path.' },
    });
    expect(create.id).toMatch(/^prop_/);
    expect(await memory.proposals.listPending()).toHaveLength(1);
    const approved = await memory.proposals.approve(create.id);
    expect(approved.status).toBe('approved');
    expect(approved.appliedEntryId).toMatch(/^mem_/);
    const entry = await memory.entries.get(approved.appliedEntryId ?? '');
    expect(entry.body).toContain('pnpm vitest');

    const reject = await memory.proposals.create({ type: 'forget', title: 'Forget old', targetId: entry.id });
    const rejected = await memory.proposals.reject(reject.id, 'still useful');
    expect(rejected.status).toBe('rejected');
    expect(rejected.decisionReason).toBe('still useful');
    expect(await memory.proposals.listPending()).toHaveLength(0);
  });

  it('approves concurrent and repeated calls idempotently', async () => {
    const { memory } = await setup();
    const proposal = await memory.proposals.create({
      type: 'create',
      title: 'Approve once',
      entry: { scope: 'user', title: 'Approve once', body: 'Only one entry should be created.' },
    });
    const results = await Promise.all([
      memory.proposals.approve(proposal.id),
      memory.proposals.approve(proposal.id),
    ]);
    expect(results.every((item) => item.status === 'approved')).toBe(true);
    const entries = await memory.entries.list();
    expect(entries.filter((entry) => entry.title === 'Approve once')).toHaveLength(1);
    expect(await memory.proposals.listPending()).toHaveLength(0);

    const repeated = await memory.proposals.approve(proposal.id);
    expect(repeated.status).toBe('approved');
    expect(repeated.appliedEntryId).toBe(results[0]?.appliedEntryId);
  });
});

describe('NoteStore', () => {
  it('writes timestamped notes and lists them', async () => {
    const { memory } = await setup();
    const note = await memory.notes.save('Remember release command pnpm release');
    expect(note.id).toMatch(/^note_/);
    expect(note.file).toMatch(/notes|.*\.md/);
    const notes = await memory.notes.list();
    expect(notes).toHaveLength(1);
    expect(notes[0]?.text).toContain('pnpm release');
  });

  it('keeps same-second Chinese and identical notes as unique files', async () => {
    const { memory } = await setup();
    const text = '记住发布前必须运行完整检查';
    const [first, second] = await Promise.all([memory.notes.save(text), memory.notes.save(text)]);
    expect(first.id).not.toBe(second.id);
    expect(first.file).not.toBe(second.file);
    expect(first.file).toContain(first.id);
    expect(second.file).toContain(second.id);
    const notes = await memory.notes.list();
    expect(notes).toHaveLength(2);
    expect(notes.every((note) => note.text === text)).toBe(true);
  });
});

describe('JobStore leases and retries', () => {
  it('enforces ownership, lease expiry and retry budget', async () => {
    const { dir } = await setup();
    const fs = await SafeFs.open(dir);
    const jobs = new JobStore(fs, 250, 3);
    await jobs.reset('extraction', 'sess_job');
    const first = await jobs.claim('extraction', 'sess_job', 'worker-a');
    expect(first?.token).toBeTruthy();
    expect(await jobs.claim('extraction', 'sess_job', 'worker-b')).toBeNull();
    await expect(jobs.complete('extraction', 'sess_job', 'wrong-token')).rejects.toThrow(/ownership/);
    await new Promise((resolve) => setTimeout(resolve, 300));
    const second = await jobs.claim('extraction', 'sess_job', 'worker-b');
    expect(second?.token).not.toBe(first?.token);
    const failedOnce = await jobs.fail('extraction', 'sess_job', second?.token ?? '', 'boom', 0);
    expect(failedOnce.status).toBe('error');
    expect(failedOnce.retryRemaining).toBe(1);
    const retry = await jobs.claim('extraction', 'sess_job');
    expect(retry).not.toBeNull();
    await jobs.fail('extraction', 'sess_job', retry?.token ?? '', 'boom again', 0);
    expect(await jobs.claim('extraction', 'sess_job')).toBeNull();
  });
});

describe('redactSecrets', () => {
  it('redacts common credentials', () => {
    const redacted = redactSecrets([
      'API_KEY=test-dummy-000000000000000000',
      'password: hunter2-secret',
      'Authorization: Bearer abcdefghijklmnopqrstuvwxyz123456',
      'postgres://alice:supersecret@db.example.com/app',
    ].join('\n'));
    expect(redacted).toContain('[REDACTED');
    expect(redacted).not.toContain('hunter2-secret');
    expect(redacted).not.toContain('supersecret');
    expect(redacted).not.toContain('test-dummy-000000000000000000');
  });
});

