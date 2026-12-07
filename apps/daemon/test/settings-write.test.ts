import { mkdtemp, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ModelChoice } from '@unagent/contracts';
import { describe, expect, it } from 'vitest';
import { parseSettings } from '../src/settings.ts';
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

describe('writing reasoning_effort inside [selected_model]', () => {
  it('adds the effort to the rewritten provider block', () => {
    const next = renderSelectedModel(FILE, { provider: 'relay', model: 'm' }, 'max');
    expect(next).toContain('[selected_model]\nprovider = "relay"\nmodel = "m"\nreasoning_effort = "max"\n');
    // It never revives the legacy [model] table.
    expect(next).not.toMatch(/^\[model\]\s*$/m);
  });

  it('replaces an existing effort in the block', () => {
    const text = '[selected_model]\nname = "a"\nreasoning_effort = "high"\n\n[approval]\nmode = "ask"\n';
    const next = renderSelectedModel(text, { name: 'a' }, 'max');
    expect(next).toContain('[selected_model]\nname = "a"\nreasoning_effort = "max"\n');
    expect(next).toContain('[approval]\nmode = "ask"');
    expect(next.match(/reasoning_effort/g)).toHaveLength(1);
  });

  it('removes the effort on an explicit null reset', () => {
    const text = '[selected_model]\nname = "a"\nreasoning_effort = "high"\n';
    const next = renderSelectedModel(text, { name: 'a' }, null);
    expect(next).toBe('[selected_model]\nname = "a"\n');
  });

  it('clears a stale effort on a model-only switch (undefined), matching the session reset', () => {
    const text = '[selected_model]\nprovider = "relay"\nmodel = "old"\nreasoning_effort = "max"\n';
    const next = renderSelectedModel(text, { provider: 'relay', model: 'new' });
    expect(next).toBe('[selected_model]\nprovider = "relay"\nmodel = "new"\n');
  });

  it('adds no effort when the block had none and none is given', () => {
    const text = '[selected_model]\nname = "a"\n[approval]\nmode = "ask"\n';
    expect(renderSelectedModel(text, { name: 'b' })).toBe('[selected_model]\nname = "b"\n[approval]\nmode = "ask"\n');
  });

  // Regression: persisting effort used to append a bare `[model] reasoning_effort=...`
  // table to a file on the provider/new format whose [model] was only a commented
  // template. parseSettings then failed with "model.base_url is required" and the
  // daemon could not start. Writing into [selected_model] must keep the file valid.
  it('never creates a base_url-less [model] table for a provider-format settings file', () => {
    const userFile = `[selected_model]
provider = "relay"
model = "model_api/example-lite"

[providers.relay]
base_url = "https://relay.example/v1"
api_key_env = "RELAY_API_KEY"

# [model]
# base_url = "https://api.deepseek.com"
# model = "deepseek-flash"
# reasoning_effort = "high"
`;
    const next = renderSelectedModel(userFile, { provider: 'relay', model: 'model_api/example-lite' }, 'max');
    expect(next).not.toMatch(/^\[model\]\s*$/m);
    expect(next).toContain('[selected_model]\nprovider = "relay"\nmodel = "model_api/example-lite"\nreasoning_effort = "max"\n');
    const settings = parseSettings('/Users/tester/.unAgent/settings.toml', next, { RELAY_API_KEY: 'k' });
    expect(settings.selectedModel).toBe('model-api-example-lite');
    expect(settings.selectedEffort).toBe('max');
  });

  it('round-trips an effort choice through an atomic write', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'unagent-effort-'));
    const file = join(dir, 'settings.toml');
    await writeFile(file, FILE, { mode: 0o600 });
    await writeSelectedModel(file, { name: 'deepseek-flash' }, 'high');
    const text = await readFile(file, 'utf8');
    expect(text).toContain('[selected_model]\nname = "deepseek-flash"\nreasoning_effort = "high"\n');
    await writeSelectedModel(file, { name: 'deepseek-flash' }, null);
    expect(await readFile(file, 'utf8')).not.toContain('reasoning_effort');
  });
});
