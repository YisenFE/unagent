import { createKernel } from '@unagent/kernel';
import { FakeModel, testProfile } from '@unagent/testkit';
import { describe, expect, it } from 'vitest';
import { BUILTIN_PLUGINS, agentCatalog, defaultProfile, parseSettings, selectedModel } from '../src/index.ts';

const parse = (text: string) => parseSettings('s.toml', text);

const MODELS = `
[selected_model]
name = "example"

[models.example]
description = "Cheap; good for research and summaries."
base_url = "https://relay.example"
model = "example/model"
api_key_env = "EXAMPLE_API_KEY"
context_window = 300000

[models.claude]
plugin = "model-anthropic"
description = "Strong at writing code."
model = "claude-opus-5-5"
api_key_env = "UNAGENT_TEST_ANTHROPIC_KEY"
effort = "high"

[capabilities.shell]
description = "Run shell commands."
plugins = ["tools-shell"]

[presets.builder]
description = "Writes code on Claude."
model = "claude"
prompt = "You write code."
trusted = true
`;

describe('[models.*] and [selected_model]', () => {
  it('reads every model the same way and runs the main agent on the selected one', () => {
    const settings = parse(MODELS);
    expect(settings.selectedModel).toBe('example');
    expect(selectedModel(settings)).toEqual({
      name: 'example', plugin: 'model-openai-compat', description: 'Cheap; good for research and summaries.', contextWindow: 300_000,
      config: { baseUrl: 'https://relay.example', model: 'example/model', apiKeyEnv: 'EXAMPLE_API_KEY' },
    });
    expect(settings.models[1]).toMatchObject({ name: 'claude', plugin: 'model-anthropic', config: { model: 'claude-opus-5-5', apiKeyEnv: 'UNAGENT_TEST_ANTHROPIC_KEY', effort: 'high' } });
    const main = defaultProfile('/data', settings).find((entry) => entry.plugin.provides?.includes('model') === true);
    expect(main?.plugin).toBe(BUILTIN_PLUGINS['model-openai-compat']);
    expect(main?.config).toEqual({ baseUrl: 'https://relay.example', model: 'example/model', apiKeyEnv: 'EXAMPLE_API_KEY' });
    const catalog = agentCatalog(settings, BUILTIN_PLUGINS);
    expect(catalog?.models?.map((model) => model.name)).toEqual(['example', 'claude']);
    expect(catalog?.presets).toEqual([{ name: 'builder', description: 'Writes code on Claude.', model: 'claude', prompt: 'You write code.', trusted: true }]);
    expect(catalog?.capabilities?.[0]?.plugins[0]?.plugin).toBe(BUILTIN_PLUGINS['tools-shell']);
  });

  it('offers the catalog for one model and no extras, and accepts the short selected_model form', () => {
    const one = parse('selected_model = "example"\n[models.example]\nbase_url = "https://x"\nmodel = "m"\napi_key_env = "K"\n');
    expect(one.selectedModel).toBe('example');
    const catalog = agentCatalog(one, BUILTIN_PLUGINS);
    expect(catalog?.models?.map((model) => model.name)).toEqual(['example']);
    expect(catalog?.capabilities).toEqual([]);
    expect(catalog?.presets).toEqual([]);
  });

  it('returns no catalog only when there is no model, capability or preset', () => {
    const empty = { models: [], agents: undefined };
    expect(agentCatalog(empty, BUILTIN_PLUGINS)).toBeUndefined();
  });

  it('runs the model [selected_model] names, and never guesses one from the list', () => {
    // [selected_model] wins over the order the tables are written in.
    expect(parse('[models.a]\nmodel = "x"\n[models.b]\nmodel = "y"\n[selected_model]\nname = "b"\n').selectedModel).toBe('b');
    // The short form means the same thing.
    expect(parse('selected_model = "b"\n[models.a]\nmodel = "x"\n[models.b]\nmodel = "y"\n').selectedModel).toBe('b');
    // The list is only what /model may switch to: without a selection there is no startup model.
    expect(() => parse('[models.a]\nmodel = "x"\n[models.b]\nmodel = "y"\n')).toThrow('[selected_model] is required');
    expect(() => parse('[models.a]\nbase_url = "https://x"\nmodel = "x"\napi_key_env = "K"\n')).toThrow('[selected_model] is required');
    // An earlier [model] table is the model itself, not an entry of the list.
    expect(parse('[model]\nbase_url = "https://x"\nmodel = "m"\napi_key_env = "K"\n[models.b]\nmodel = "y"\n').selectedModel).toBe('default');
  });

  it('says what is wrong, with the key path', () => {
    expect(() => parse('[selected_model]\nname = "gone"\n[models.a]\nmodel = "x"\n')).toThrow('selected_model "gone" is not one of the configured models: a');
    expect(() => parse('[models.a]\nplugin = "nope"\n')).toThrow('models.a.plugin: "nope" is not a built-in plugin');
    expect(() => parse('[models.a]\nplugin = "tools-shell"\n')).toThrow('models.a.plugin: "tools-shell" does not provide a model');
    expect(() => parse('[models.a]\napi_key = "replace-with-your-key"\n')).toThrow(/set models.a.api_key to your API key/);
    expect(() => parse('[models.a]\nmodel = "x"\ncontext_window = 5\n')).toThrow('models.a.context_window must be an integer of at least 1000');
    expect(() => parse('[approval]\nmode = "ask"\n')).toThrow(/no model is configured/);
  });

  it('points an old [subagents] table to the new tables instead of ignoring it', () => {
    expect(() => parse('[subagents.model.example]\nmodel = "x"\n[models.a]\nmodel = "y"\n')).toThrow(/\[subagents\] was replaced: put each model in its own \[models.<name>\] table/);
  });

  it('is checked when the kernel loads: a missing key fails at startup, not when the model picks the entry', async () => {
    delete process.env.UNAGENT_TEST_ANTHROPIC_KEY;
    process.env.EXAMPLE_API_KEY = 'test-key';
    const catalog = agentCatalog(parse(MODELS), BUILTIN_PLUGINS);
    const { plugins } = testProfile({ model: new FakeModel() });
    await expect(createKernel({ plugins, ...(catalog === undefined ? {} : { subagents: catalog }) })).rejects.toThrow('environment variable UNAGENT_TEST_ANTHROPIC_KEY is not set');
    process.env.UNAGENT_TEST_ANTHROPIC_KEY = 'test-key';
    const kernel = await createKernel({ plugins, ...(catalog === undefined ? {} : { subagents: catalog }) });
    await kernel.dispose();
    delete process.env.UNAGENT_TEST_ANTHROPIC_KEY;
    delete process.env.EXAMPLE_API_KEY;
  });
});
