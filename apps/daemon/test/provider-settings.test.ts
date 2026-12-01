import { describe, expect, it } from 'vitest';
import { defaultProfile } from '../src/profile.ts';
import { parseSettings } from '../src/settings.ts';

const RELAY = `
[providers.relay]
base_url = "https://relay.example.com/v1"
api_key_env = "RELAY_API_KEY"
allow = ["example-*", "deepseek-*"]
context_window = 200000
thinking = "high"

[providers.deepseek]
base_url = "https://api.deepseek.com"
api_key = "sk-inline"

[selected_model]
provider = "relay"
model = "example-pro"
`;

describe('[providers.*] and [selected_model] provider/model', () => {
  it('turns the selected provider model into the entry the main agent runs', () => {
    const settings = parseSettings('/s/settings.toml', RELAY);
    expect(settings.selectedModel).toBe('example-pro');
    const entry = settings.models.find((model) => model.name === 'example-pro');
    // The endpoint's own config, one model id, its key inherited: no [models.x] table needed.
    expect(entry).toMatchObject({
      plugin: 'model-openai-compat',
      contextWindow: 200_000,
      config: { baseUrl: 'https://relay.example.com/v1', model: 'example-pro', apiKeyEnv: 'RELAY_API_KEY', thinking: 'high' },
    });
    expect(entry?.config.apiKey).toBeUndefined();
  });

  it('keeps every provider for the source plugin, with its own key and whitelist', () => {
    const settings = parseSettings('/s/settings.toml', RELAY);
    expect(settings.providers?.map((provider) => provider.name)).toEqual(['relay', 'deepseek']);
    expect(settings.providers?.[0]).toMatchObject({ baseUrl: 'https://relay.example.com/v1', apiKeyEnv: 'RELAY_API_KEY', allow: ['example-*', 'deepseek-*'], discover: true });
    expect(settings.providers?.[1]).toMatchObject({ apiKey: 'sk-inline', plugin: 'model-openai-compat' });
  });

  it('registers the discovery plugin only for providers that ask for it', () => {
    const settings = parseSettings('/s/settings.toml', RELAY);
    const profile = defaultProfile('/h', { ...settings, providers: (settings.providers ?? []).map((provider) => ({ ...provider, discover: provider.name === 'relay' })) });
    const source = profile.find((entry) => entry.plugin.name === 'model-source-http');
    expect(source?.config).toMatchObject({ home: '/h', providers: [{ name: 'relay' }] });
    expect((source?.config as { providers: unknown[] }).providers).toHaveLength(1);
    expect(defaultProfile('/h', { ...settings, providers: undefined }).some((entry) => entry.plugin.name === 'model-source-http')).toBe(false);
  });

  it('discovers only from the endpoints served by the plugin the session starts on', () => {
    const settings = parseSettings('/s/settings.toml', `${RELAY}
[providers.claude]
base_url = "https://api.anthropic.com"
plugin = "model-anthropic"
`);
    const profile = defaultProfile('/h', settings);
    const providers = (profile.find((entry) => entry.plugin.name === 'model-source-http')?.config as { providers: { name: string }[] }).providers;
    // Switching to another plugin is P4: its history would hold that plugin's own message.raw.
    expect(providers.map((provider) => provider.name)).toEqual(['relay', 'deepseek']);
  });

  it('still reads hand-written [models.x] entries, which win a name clash', () => {
    const settings = parseSettings('/s/settings.toml', `${RELAY}
[models.example-pro]
base_url = "https://example.test"
model = "other"
api_key = "sk-explicit"
`);
    expect(settings.selectedModel).toBe('example-pro');
    expect(settings.models.find((model) => model.name === 'example-pro')?.config).toMatchObject({ baseUrl: 'https://example.test', model: 'other' });
  });

  it('names problems in the file that has them', () => {
    const bad = (text: string) => expect(() => parseSettings('/s/settings.toml', text)).toThrow(/settings\.toml/);
    bad('[providers.relay]\napi_key_env = "X"\n[selected_model]\nprovider = "relay"\nmodel = "m"\n');
    bad('[providers.relay]\nbase_url = "https://x"\nplugin = "tools-fs"\n[selected_model]\nprovider = "relay"\nmodel = "m"\n');
    bad('[providers.relay]\nbase_url = "https://x"\napi_key = "a"\napi_key_env = "B"\n[selected_model]\nprovider = "relay"\nmodel = "m"\n');
    bad('[providers.relay]\nbase_url = "https://x"\n[selected_model]\nprovider = "nope"\nmodel = "m"\n');
    // A provider with no key at all is allowed here: the model plugin reads OPENAI_API_KEY, as before.
    expect(parseSettings('/s/settings.toml', '[providers.relay]\nbase_url = "https://x"\n[selected_model]\nprovider = "relay"\nmodel = "m"\n').providers).toHaveLength(1);
  });
});
