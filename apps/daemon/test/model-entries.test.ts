import { describe, expect, it } from 'vitest';
import { modelEntries } from '../src/profile.ts';
import { DEFAULT_MEMORY_SETTINGS } from '../src/memory-settings.ts';
import type { Settings } from '../src/settings.ts';

const settings = (models: Settings['models'], providers: Settings['providers'] = []): Settings => ({
  models,
  selectedModel: models[0]?.name ?? 'claude',
  approval: { mode: 'read-only', allowTools: [], denyTools: [] },
  memory: DEFAULT_MEMORY_SETTINGS,
  providers,
});

describe('model entry capabilities', () => {
  it('gives an Anthropic model its plugin effort ladder', () => {
    const [entry] = modelEntries(settings([
      { name: 'claude', plugin: 'model-anthropic', description: '', contextWindow: 200_000, config: { model: 'claude-opus-5-5' } },
    ]));
    expect(entry?.info?.effortLevels).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
  });

  it('leaves endpoints without a declared ladder to discovery', () => {
    const [entry] = modelEntries(settings([
      { name: 'deepseek', plugin: 'model-openai-compat', description: '', contextWindow: 128_000, config: { model: 'deepseek-flash' } },
    ]));
    expect(entry?.info).toBeUndefined();
  });

  it('keeps the selected provider ladder even if the endpoint was overridden', () => {
    const [entry] = modelEntries(settings(
      [{
        name: 'example-lite',
        plugin: 'model-openai-compat',
        description: '',
        contextWindow: 1_000_000,
        source: { provider: 'relay', model: 'model_api/example-lite-20261124-1' },
        // An env override may point the selected entry somewhere else; the provider still names the ladder.
        config: { baseUrl: 'https://api.deepseek.com', model: 'model_api/example-lite-20261124-1' },
      }],
      [{
        name: 'relay',
        plugin: 'model-openai-compat',
        baseUrl: 'https://relay.example.com/v1',
        discover: true,
        effortLevels: ['none', 'low', 'high'],
      }],
    ));
    expect(entry?.info?.effortLevels).toEqual(['none', 'low', 'high']);
  });

  it('prefers a provider per-model override for the selected entry', () => {
    const [entry] = modelEntries(settings(
      [{
        name: 'example-lite',
        plugin: 'model-openai-compat',
        description: '',
        contextWindow: 1_000_000,
        source: { provider: 'relay', model: 'model_api/example-lite-20261124-1' },
        config: { baseUrl: 'https://relay.example.com/v1', model: 'model_api/example-lite-20261124-1' },
      }],
      [{
        name: 'relay',
        plugin: 'model-openai-compat',
        baseUrl: 'https://relay.example.com/v1',
        discover: true,
        effortLevels: ['none', 'low', 'high'],
        effortLevelsByModel: { 'model_api/example-lite-20261124-1': ['low', 'high'] },
      }],
    ));
    expect(entry?.info?.effortLevels).toEqual(['low', 'high']);
  });
});
