import { definePlugin, modelKeyFor, type DiscoveredModel } from '@unagent/contracts';
import { describe, expect, it } from 'vitest';
import { mergeModelEntries, type ModelEntrySpec } from '../src/index.ts';

const plugin = definePlugin({
  name: 'test-model',
  provides: ['model'],
  resolveConfig: () => undefined,
  apply: () => undefined,
});

const explicit = (baseUrl: string): ModelEntrySpec => ({
  name: 'deepseek-flash',
  provider: 'api.deepseek.com',
  description: 'hand written',
  contextWindow: 64_000,
  plugin,
  config: { baseUrl, model: 'deepseek-flash', reasoningEffort: 'high' },
});

const discovered = (baseUrl: string): DiscoveredModel => ({
  name: 'deepseek-flash',
  provider: 'deepseek',
  description: 'from endpoint',
  contextWindow: 1_000_000,
  plugin,
  config: { baseUrl, model: 'deepseek-flash' },
  info: { id: 'deepseek-flash', effortLevels: ['low', 'high', 'max'] },
});

describe('mergeModelEntries', () => {
  it('lets an explicit same-endpoint entry keep its window but inherit the discovered effort ladder', () => {
    const [merged] = mergeModelEntries([explicit('https://api.deepseek.com/')], [discovered('https://api.deepseek.com')]);
    expect(merged?.description).toBe('hand written');
    expect(merged?.contextWindow).toBe(64_000);
    expect(merged?.provider).toBe('api.deepseek.com');
    expect(merged?.info?.effortLevels).toEqual(['low', 'high', 'max']);
  });

  it('does not borrow info from a same-named model on another endpoint', () => {
    const [merged] = mergeModelEntries([explicit('https://api.deepseek.com')], [discovered('https://other.example.com')]);
    expect(merged?.info).toBeUndefined();
  });

  it('keeps the same raw model id from different providers as distinct entries', () => {
    const sharedId = 'demo-1.2';
    const fromProvider = (provider: string, baseUrl: string): DiscoveredModel => ({
      name: modelKeyFor(provider, sharedId),
      provider,
      description: provider,
      contextWindow: 272_000,
      plugin,
      config: { baseUrl, model: sharedId },
      info: { id: sharedId },
    });
    const merged = mergeModelEntries([], [
      fromProvider('gateway', 'https://gateway.example/v1'),
      fromProvider('codex', 'https://chatgpt.example/backend-api'),
    ]);
    expect(merged.map((entry) => entry.name)).toEqual([
      'gateway/demo-1.2',
      'codex/demo-1.2',
    ]);
    expect(merged.map((entry) => entry.provider)).toEqual(['gateway', 'codex']);
  });
});
