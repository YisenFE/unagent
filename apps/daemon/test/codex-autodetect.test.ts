import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Scope, loadPlugins } from '@unagent/kernel';
import { CODEX_DEFAULT_BASE_URL } from '@unagent/plugin-model-codex-subscription';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultProfile, discoveryPluginEntries } from '../src/profile.ts';
import { createModelDiscovery, createSessionModelResolver } from '../src/session-models.ts';
import { createSessionCatalogResolver } from '../src/session-catalog.ts';
import { writeSelectedModel } from '../src/settings-write.ts';
import { loadSettings, parseSettings, type Settings } from '../src/settings.ts';

const dirs: string[] = [];
const oldCodexHome = process.env.CODEX_HOME;
afterEach(async () => {
  process.env.CODEX_HOME = oldCodexHome;
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

const settings = { selectedModel: 'm', models: [{ name: 'm', plugin: 'model-openai-compat', config: {} }], providers: [] } as unknown as Settings;

describe('codex auto-discovery', () => {
  it('adds the codex source when CODEX_HOME/auth.json exists', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'codex-home-')); dirs.push(dir);
    await writeFile(join(dir, 'auth.json'), JSON.stringify({ tokens: { access_token: 'x', refresh_token: 'r' } }));
    process.env.CODEX_HOME = dir;
    const entries = discoveryPluginEntries('/data', settings);
    expect(entries.some((e) => (e.plugin as { name?: string }).name === 'model-codex-source')).toBe(true);
  });

  it('combines Codex with HTTP discovery instead of registering duplicate model sources', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'codex-with-http-')); dirs.push(dir);
    await writeFile(join(dir, 'auth.json'), JSON.stringify({ tokens: { access_token: 'x', refresh_token: 'r' } }));
    process.env.CODEX_HOME = dir;
    const settings = parseSettings('/tmp/settings.toml', `
[providers.relay]
base_url = "https://relay.example.com/v1"
api_key = "sk-test"
discover = true
[selected_model]
provider = "relay"
model = "example-pro"
`, process.env);
    const entries = discoveryPluginEntries('/data', settings);
    expect(entries.map((entry) => entry.plugin.name)).toEqual(['model-source-multi']);

    const scope = new Scope('test');
    try {
      await loadPlugins(scope, entries);
      expect(scope.tryGet('modelSource')).toBeDefined();
    } finally {
      await scope.dispose();
    }
  });

  it('keeps HTTP and Codex choices after selecting Codex, refreshing and restarting', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'codex-switch-')); dirs.push(dir);
    process.env.CODEX_HOME = dir;
    await writeFile(join(dir, 'auth.json'), JSON.stringify({ tokens: { access_token: 'test', account_id: 'test' } }));
    const file = join(dir, 'settings.toml');
    const id = 'demo-1.2';
    await writeFile(file, `
[providers.relay]
base_url = "https://relay.example/v1"
api_key = "sk-test"
[providers.disabled]
base_url = "https://disabled.example/v1"
discover = false
[models.backup]
base_url = "https://backup.example/v1"
api_key = "sk-test"
model = "backup-model"
[selected_model]
provider = "relay"
model = "${id}"
`);
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) =>
      String(url).includes('/codex/models?')
        ? Response.json({ models: [{ slug: id, supported_reasoning_levels: [{ effort: 'high' }] }] })
        : Response.json({ data: [{ id }] }));
    const root = new Scope('test');
    try {
      const expected = ['backup', `codex/${id}`, `relay/${id}`];
      const first = await createSessionModelResolver(file, dir)({ scope: root.fork('first'), isNew: true });
      expect(first?.directory.list().map((choice) => choice.name).sort()).toEqual(expected);
      await writeSelectedModel(file, { provider: 'codex', model: id }, 'high');
      await first?.directory.refresh?.();
      expect(first?.directory.list().map((choice) => choice.name).sort()).toEqual(expected);

      const discovery = createModelDiscovery(file, dir);
      const scope = root.fork('restart');
      const next = await createSessionModelResolver(file, dir, discovery)({ scope, isNew: true });
      expect(next?.defaultModel).toBe(`codex/${id}`);
      expect(next?.directory.list().map((choice) => choice.name).sort()).toEqual(expected);
      expect((await next?.directory.open(`codex/${id}`))?.choice.info?.effortLevels).toEqual(['high']);
      expect((await next?.directory.open(`relay/${id}`))?.provider.id).toBe(`openai-auto:${id}`);
      const catalog = await createSessionCatalogResolver(file, discovery)({ scope });
      expect(catalog?.view.models.map((model) => model.name).sort()).toEqual(expected);
      expect(fetchMock.mock.calls.some(([url]) => String(url).includes('disabled.example'))).toBe(false);
    } finally {
      fetchMock.mockRestore();
      await root.dispose();
    }
  });

  it('resolves a persisted provider+model selection on restart', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'codex-restart-')); dirs.push(dir);
    await writeFile(join(dir, 'auth.json'), JSON.stringify({ tokens: { access_token: 'x', refresh_token: 'r' } }));
    process.env.CODEX_HOME = dir;
    const toml = '[selected_model]\nprovider = "codex"\nmodel = "gpt-5.6-sol"\n';
    const parsed = parseSettings('/tmp/settings.toml', toml, process.env);
    expect(parsed.selectedModel).toBe('codex/gpt-5.6-sol');
    expect((parsed.providers ?? []).some((p) => p.name === 'codex' && p.plugin === 'model-codex-subscription' && p.discover === false)).toBe(true);
    expect(parsed.models.some((m) => m.name === 'codex/gpt-5.6-sol' && m.plugin === 'model-codex-subscription')).toBe(true);
  });

  it('auto-selects a default codex model for a pristine first-run template', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'codex-pristine-')); dirs.push(dir);
    await writeFile(join(dir, 'auth.json'), JSON.stringify({ tokens: { access_token: 'x', refresh_token: 'r' } }));
    process.env.CODEX_HOME = dir;
    const parsed = parseSettings('/tmp/settings.toml', '# only comments\n', process.env);
    expect(parsed.selectedModel).toBe('codex/gpt-5.6-sol');
    expect(parsed.models.some((m) => m.name === 'codex/gpt-5.6-sol' && m.plugin === 'model-codex-subscription')).toBe(true);
  });

  it('loadSettings skips setup for a fresh install with codex login', async () => {
    const home = await mkdtemp(join(tmpdir(), 'codex-home-')); dirs.push(home);
    await writeFile(join(home, 'auth.json'), JSON.stringify({ tokens: { access_token: 'x', refresh_token: 'r' } }));
    process.env.CODEX_HOME = home;
    const root = await mkdtemp(join(tmpdir(), 'unagent-fresh-')); dirs.push(root);
    const result = await loadSettings(join(root, 'settings.toml'));
    expect(result.status).toBe('loaded');
    if (result.status !== 'loaded') throw new Error('expected loaded');
    expect(result.settings.selectedModel).toBe('codex/gpt-5.6-sol');
  });

  it('omits the codex source without a login file', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'codex-empty-')); dirs.push(dir);
    process.env.CODEX_HOME = dir;
    const entries = discoveryPluginEntries('/data', settings);
    expect(entries.some((e) => (e.plugin as { name?: string }).name === 'model-codex-source')).toBe(false);
  });

  it('ignores the login with auto_detect = false unless Codex is configured explicitly', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'codex-opt-out-')); dirs.push(dir);
    process.env.CODEX_HOME = dir;
    await writeFile(join(dir, 'auth.json'), JSON.stringify({ tokens: { access_token: 'x', account_id: 'test' } }));
    const main = '[selected_model]\nname = "main"\n';
    const base = '[codex]\nauto_detect = false\n[models.main]\nbase_url = "https://main.example/v1"\napi_key = "sk-test"\nmodel = "main"\n';
    const parse = (extra: string): Settings => parseSettings('/tmp/settings.toml', base + extra, process.env);
    const usesCodex = (value: Settings): boolean => discoveryPluginEntries('/data', value).some((entry) => entry.plugin.name === 'model-codex-source');

    const optedOut = parse(main);
    expect(optedOut.providers).toBeUndefined();
    expect(usesCodex(optedOut)).toBe(false);
    expect(usesCodex(parse('[providers.codex]\nplugin = "model-codex-subscription"\nbase_url = "https://codex.example"\ndiscover = false\n' + main))).toBe(true);
    expect(() => parseSettings('/tmp/settings.toml', (base + main).replace('false', '"no"'), process.env)).toThrow('codex.auto_detect must be true or false');

    // What a session offers in /model and start_agent.
    const file = join(dir, 'settings.toml');
    await writeFile(file, base + main);
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('no request expected'));
    const root = new Scope('test');
    try {
      const discovery = createModelDiscovery(file, dir);
      const catalog = await createSessionCatalogResolver(file, discovery)({ scope: root.fork('session') });
      expect(catalog?.view.models.map((model) => model.name)).toEqual(['main']);
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      fetchMock.mockRestore();
      await root.dispose();
    }
  });

  it('resolves a legacy persisted codex selection under auto_detect=false without login discovery', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'codex-compat-')); dirs.push(dir);
    // The login file exists, but opt-out must ignore it for discovery.
    await writeFile(join(dir, 'auth.json'), JSON.stringify({ tokens: { access_token: 'x', refresh_token: 'r' } }));
    process.env.CODEX_HOME = dir;
    const id = 'gpt-5.6-sol';
    const toml = `[codex]
auto_detect = false
[selected_model]
provider = "codex"
model = "${id}"
`;
    const parsed = parseSettings('/tmp/settings.toml', toml, process.env);
    expect(parsed.codexAutoDetect).toBe(false);
    expect(parsed.selectedModel).toBe(`codex/${id}`);
    // The selection-only fallback must not appear as a configured provider.
    expect(parsed.providers).toBeUndefined();
    expect(parsed.models.some((m) => m.name === `codex/${id}`
      && m.plugin === 'model-codex-subscription'
      && m.source?.provider === 'codex'
      && m.source.model === id)).toBe(true);

    // The profile builds and pins the main model to the built-in Codex plugin.
    const profile = defaultProfile('/data', parsed);
    const mainCodex = profile.filter((entry) => entry.plugin.name === 'model-codex-subscription');
    expect(mainCodex).toHaveLength(1);
    expect(mainCodex[0]?.config).toMatchObject({ model: id, baseUrl: CODEX_DEFAULT_BASE_URL });
    // Selection resolution only: even with auth.json present, no catalog source.
    expect(discoveryPluginEntries('/data', parsed).some((entry) => entry.plugin.name === 'model-codex-source')).toBe(false);

    // The main model plugin resolves its config and loads without discovery.
    const scope = new Scope('compat');
    try {
      await loadPlugins(scope, mainCodex);
      expect(scope.tryGet('model')).toBeDefined();
    } finally {
      await scope.dispose();
    }

    // loadSettings must succeed (the boot path would otherwise fall back to setup mode).
    const file = join(dir, 'settings.toml');
    await writeFile(file, toml);
    const loaded = await loadSettings(file);
    expect(loaded.status).toBe('loaded');
    if (loaded.status !== 'loaded') throw new Error('expected settings to load, not setup mode');
    expect(loaded.settings.selectedModel).toBe(`codex/${id}`);

    // A fresh session keeps the persisted choice and performs no discovery fetch.
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('no discovery request expected'));
    const root = new Scope('compat-session');
    try {
      const resolver = createSessionModelResolver(file, dir);
      const resolved = await resolver({ scope: root.fork('new'), isNew: true });
      expect(resolved?.defaultModel).toBe(`codex/${id}`);
      expect(resolved?.directory.list().map((choice) => choice.name)).toContain(`codex/${id}`);
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      fetchMock.mockRestore();
      await root.dispose();
    }
  });

  it('keeps an explicit [models.codex] entry usable under auto_detect=false', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'codex-explicit-model-')); dirs.push(dir);
    await writeFile(join(dir, 'auth.json'), JSON.stringify({ tokens: { access_token: 'x' } }));
    process.env.CODEX_HOME = dir;
    const toml = `[codex]
auto_detect = false
[models.codex]
plugin = "model-codex-subscription"
model = "gpt-5.6-sol"
[selected_model]
name = "codex"
`;
    const parsed = parseSettings('/tmp/settings.toml', toml, process.env);
    expect(parsed.selectedModel).toBe('codex');
    const profile = defaultProfile('/data', parsed);
    const mainCodex = profile.filter((entry) => entry.plugin.name === 'model-codex-subscription');
    expect(mainCodex).toHaveLength(1);
    expect(mainCodex[0]?.config).toMatchObject({ model: 'gpt-5.6-sol' });
    // Explicit configuration opts the Codex catalog source back in.
    expect(discoveryPluginEntries('/data', parsed).some((entry) => entry.plugin.name === 'model-codex-source')).toBe(true);

    const scope = new Scope('explicit-model');
    try {
      await loadPlugins(scope, mainCodex);
      expect(scope.tryGet('model')).toBeDefined();
    } finally {
      await scope.dispose();
    }
  });

  it('registers no codex source under auto_detect=false with no explicit codex config', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'codex-none-')); dirs.push(dir);
    await writeFile(join(dir, 'auth.json'), JSON.stringify({ tokens: { access_token: 'x' } }));
    process.env.CODEX_HOME = dir;
    const parsed = parseSettings('/tmp/settings.toml', `[codex]
auto_detect = false
[models.main]
base_url = "https://main.example/v1"
api_key = "sk-test"
model = "main"
[selected_model]
name = "main"
`, process.env);
    expect(parsed.providers).toBeUndefined();
    expect(discoveryPluginEntries('/data', parsed).some((entry) => entry.plugin.name === 'model-codex-source')).toBe(false);
  });

  it('rejects unknown [codex] keys and non-boolean auto_detect values', () => {
    expect(() => parseSettings('/tmp/settings.toml', '[codex]\nauto_detecte = false\n', process.env))
      .toThrow('[codex].auto_detecte is not a known key');
    expect(() => parseSettings('/tmp/settings.toml', '[codex]\nauto_detect = "no"\n', process.env))
      .toThrow('codex.auto_detect must be true or false');
    expect(() => parseSettings('/tmp/settings.toml', '[codex]\nauto_detect = 1\n', process.env))
      .toThrow('codex.auto_detect must be true or false');
    expect(() => parseSettings('/tmp/settings.toml', 'codex = "off"\n', process.env))
      .toThrow('[codex] must be a table');
    // An empty [codex] table is valid and keeps detection on by default.
    const parsed = parseSettings('/tmp/settings.toml', `[codex]
[models.main]
base_url = "https://main.example/v1"
api_key = "sk-test"
model = "main"
[selected_model]
name = "main"
`, process.env);
    expect(parsed.codexAutoDetect).toBeUndefined();
  });
});
