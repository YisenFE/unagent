import { mkdtemp, readFile, stat, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SESSION_FORMAT_VERSION, asInputId, asSessionId, isHarnessError } from '@unagent/contracts';
import { EventLog } from '@unagent/kernel';
import { describe, expect, it } from 'vitest';
import { JsonlSessionStore } from '../src/index.ts';

const sessionId = asSessionId('s1');

const writeSession = async (count: number): Promise<{ store: JsonlSessionStore; file: string }> => {
  const dir = await mkdtemp(join(tmpdir(), 'unagent-jsonl-'));
  const store = new JsonlSessionStore(dir);
  const log = new EventLog(sessionId, await store.create({ formatVersion: SESSION_FORMAT_VERSION, sessionId, createdAt: 0 }), []);
  for (let n = 1; n <= count; n += 1) {
    await log.append({ type: 'input/accepted', inputId: asInputId(`i${n}`), text: `message ${n} 你好`, source: 'test' });
  }
  await log.close();
  return { store, file: join(dir, 's1', 'events.jsonl') };
};

describe('JsonlSessionStore', () => {
  it('round-trips events', async () => {
    const { store } = await writeSession(3);
    const loaded = await (await store.open(sessionId)).load();
    expect(loaded.events.map((event) => event.seq)).toEqual([1, 2, 3]);
    expect(loaded.droppedBytes).toBe(0);
  });

  it('survives truncation at every byte of the last record and loses only that record', async () => {
    const { store, file } = await writeSession(3);
    const full = await readFile(file);
    const lastStart = full.subarray(0, -1).lastIndexOf(0x0a) + 1;
    for (let cut = lastStart + 1; cut < full.length; cut += 1) {
      await writeFile(file, full.subarray(0, cut));
      const loaded = await (await store.open(sessionId)).load();
      expect(loaded.events.map((event) => event.seq)).toEqual([1, 2]);
      expect(loaded.droppedBytes).toBe(cut - lastStart);
      expect((await stat(file)).size).toBe(lastStart);
    }
  });

  it('refuses a log damaged before its last record', async () => {
    const { store, file } = await writeSession(3);
    const text = await readFile(file, 'utf8');
    await writeFile(file, text.replace('"seq":2', '"seq":9'));
    await expect((await store.open(sessionId)).load()).rejects.toSatisfy((error) => isHarnessError(error, 'log_corrupt'));
  });

  it('summarizes sessions from the log head without loading whole logs', async () => {
    const { store } = await writeSession(2);
    const summaries = await store.summaries();
    expect(summaries).toHaveLength(1);
    expect(summaries[0]?.id).toBe(sessionId);
    expect(summaries[0]?.preview).toBe('message 1 你好');
    expect(summaries[0]?.createdAt).toBe(0);
    expect(summaries[0]?.updatedAt).toBeGreaterThan(0);
    const empty = new JsonlSessionStore(await mkdtemp(join(tmpdir(), 'unagent-jsonl-empty-')));
    expect(await empty.summaries()).toEqual([]);
  });

  it('rejects session ids that could escape the store directory', async () => {
    const { store, file } = await writeSession(1);
    await truncate(file, (await stat(file)).size);
    await expect(store.open(asSessionId('../etc'))).rejects.toSatisfy((error) => isHarnessError(error, 'session_not_found'));
    expect(await store.exists(asSessionId('../s1'))).toBe(false);
  });
});
