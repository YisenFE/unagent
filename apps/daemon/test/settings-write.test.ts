import { mkdtemp, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ModelChoice } from '@unagent/contracts';
import { describe, expect, it } from 'vitest';
import { renderSelectedModel, selectedModelTarget, writeSelectedModel } from '../src/settings-write.ts';

const choice = (overrides: Partial<ModelChoice> = {}): ModelChoice => ({
  name: 'deepseek-flash', provider: 'deepseek', description: '', contextWindow: 1_000_000, ...overrides,
});

const FILE = `# keep this comment
[providers.deepseek]
base_url = "https://api.deepseek.com"
api_key_env = "DEEPSEEK_API_KEY"

[selected_model]
name = "deepseek-flash"

[approval]
mode = "allow-all"
`;

describe('writing selected_model back', () => {
  it('replaces the table in place and leaves the rest of the file alone', () => {
    const next = renderSelectedModel(FILE, { provider: 'relay', model: 'example/example-pro' });
    expect(next).toContain('# keep this comment');
    expect(next).toContain('[providers.deepseek]\nbase_url = "https://api.deepseek.com"');
    expect(next).toContain('[selected_model]\nprovider = "relay"\nmodel = "example/example-pro"\n');
    expect(next).toContain('[approval]\nmode = "allow-all"');
    expect(next).not.toContain('name = "deepseek-flash"');
  });

  it('replaces the short inline form', () => {
    const next = renderSelectedModel('selected_model = "a"\n\n[models.a]\nbase_url = "x"\n', { name: 'b' });
    expect(next).toBe('[selected_model]\nname = "b"\n\n[models.a]\nbase_url = "x"\n');
  });

  it('appends the table when the file has none', () => {
    expect(renderSelectedModel('[providers.x]\nbase_url = "x"\n', { name: 'a' })).toBe('[providers.x]\nbase_url = "x"\n\n[selected_model]\nname = "a"\n');
    expect(renderSelectedModel('', { name: 'a' })).toBe('[selected_model]\nname = "a"\n');
  });

  it('records a discovered model as its provider and id, a hand-written one by name', () => {
    expect(selectedModelTarget(choice({ info: { id: 'example/example-pro' }, provider: 'relay' }), ['relay', 'deepseek']))
      .toEqual({ provider: 'relay', model: 'example/example-pro' });
    // A [models.x] entry is its own provider: it has no id and is recorded by name.
    expect(selectedModelTarget(choice({ provider: 'deepseek-flash' }), ['relay'])).toEqual({ name: 'deepseek-flash' });
  });

  it('writes the file atomically and keeps it private', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'unagent-settings-'));
    const file = join(dir, 'settings.toml');
    await writeFile(file, FILE, { mode: 0o600 });
    await writeSelectedModel(file, { name: 'example-flash' });
    expect(await readFile(file, 'utf8')).toContain('name = "example-flash"');
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    // Nothing half-written is left behind.
    const leftovers = (await readdir(dir)).filter((name) => name.includes('tmp'));
    expect(leftovers).toEqual([]);
  });

  it('writes nothing when the file already says it', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'unagent-settings-'));
    const file = join(dir, 'settings.toml');
    const text = '[selected_model]\nname = "a"\n';
    await writeFile(file, text, { mode: 0o600 });
    await writeSelectedModel(file, { name: 'a' });
    expect(await readFile(file, 'utf8')).toBe(text);
  });
});
