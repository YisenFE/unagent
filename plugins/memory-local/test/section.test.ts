import { asSessionId } from '@unagent/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryLocalStore, resolveMemoryLocalConfig, SessionSections } from '../src/index.ts';
import { removeDir, tempDir } from './helpers.ts';

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await removeDir(dir);
});

describe('SessionSections', () => {
  it('holds back only additions, until a compaction or a renewal', async () => {
    const dir = await tempDir();
    dirs.push(dir);
    const config = resolveMemoryLocalConfig({ dir });
    const store = await MemoryLocalStore.open(config);
    const sections = new SessionSections();
    const add = (title: string) => store.entries.create({ scope: 'user', title, body: `${title} body` });
    const section = (historyEpoch = 0, id = 'sess_a') =>
      sections.build({ fs: store.fs, entries: store.entries, config }, { cwd: dir, session: { id: asSessionId(id), historyEpoch } });

    const first = await add('alpha');
    const shown = await section();
    expect(shown).toContain('alpha');
    await add('beta');
    // Recording a use reorders entries but says nothing new.
    await store.entries.markUsed(first.id);
    expect(await section()).toBe(shown);
    expect(await section(0, 'sess_b')).toContain('beta');
    expect(await section(9)).toContain('beta');

    await add('gamma');
    expect(await section(9)).not.toContain('gamma');
    sections.renew('sess_a');
    expect(await section(9)).toContain('gamma');

    await store.entries.updateContent(first.id, { description: 'corrected' });
    expect(await section(9)).toContain('corrected');
    await store.entries.forget(first.id);
    expect(await section(9)).not.toContain('alpha');
    expect(await section(0, 'sess_b')).not.toContain('alpha');
  });
});
