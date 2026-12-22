import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ExecContext, JsonValue } from '@unagent/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import { createMemorySearchTool, MemoryLocalStore, resolveMemoryLocalConfig } from '../src/index.ts';

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

describe('memory_search', () => {
  it('returns only entries that match, and no more than the requested limit', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'unagent-memory-search-'));
    dirs.push(dir);
    const config = resolveMemoryLocalConfig({ dir });
    const store = await MemoryLocalStore.open(config);
    await store.entries.create({ scope: 'user', title: '发版流程', body: '先跑测试，再打标签' });
    await store.entries.create({ scope: 'user', title: 'package manager', body: 'always use pnpm' });
    await store.entries.create({ scope: 'user', title: 'lockfile', body: 'commit pnpm-lock.yaml' });
    const tool = createMemorySearchTool({ store, config });
    const titles = async (input: JsonValue): Promise<string[]> => {
      const result = await tool.execute(input, { cwd: dir } as unknown as ExecContext);
      if (result.status !== 'ok') throw new Error(result.message);
      return (result.output as { results: { entry: { title: string } }[] }).results.map((hit) => hit.entry.title).sort();
    };

    expect(await titles({ query: 'kubernetes' })).toEqual([]);
    expect(await titles({ query: '怎么发版' })).toEqual(['发版流程']);
    expect(await titles({ query: 'pnpm' })).toEqual(['lockfile', 'package manager']);
    expect(await titles({ query: 'pnpm', limit: 1 })).toHaveLength(1);
    // Part of a word: found as raw text although no whole token matches.
    expect(await titles({ query: 'ackage' })).toEqual(['package manager']);
  });
});
