import { describe, expect, it } from 'vitest';
import { BUILTIN_PLUGINS, agentCatalog, parseSettings } from '../src/index.ts';

const parse = (text: string) => parseSettings('s.toml', text);

describe('[models.*] and [selected_model]', () => {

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

});
