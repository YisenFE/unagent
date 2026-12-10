import { createServer } from 'node:http';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { definePlugin, modelNameFor, type PluginDefinition } from '@unagent/contracts';
import { createKernel, type Kernel } from '@unagent/kernel';
import { FakeModel, testProfile } from '@unagent/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { modelSourceHttp } from '../src/index.ts';

const kernels: Kernel[] = [];
const servers: { close: () => Promise<void> }[] = [];
afterEach(async () => {
  for (const kernel of kernels.splice(0)) await kernel.dispose();
  for (const server of servers.splice(0)) await server.close();
});

/** The model plugin a provider names; the source only passes it through. */
const modelPlugin: PluginDefinition<unknown> = definePlugin({
  name: 'model-openai-compat', provides: ['model'], resolveConfig: () => undefined,
  apply(ctx) {
    ctx.provide('model', new FakeModel([]));
  },
});

/** An endpoint that answers GET /models with `body`, and remembers the headers it was asked with. */
const endpoint = async (body: unknown, status = 200) => {
  const seen: { url?: string; authorization?: string } = {};
  const server = createServer((request, response) => {
    seen.url = request.url;
    seen.authorization = request.headers.authorization;
    response.writeHead(status, { 'content-type': 'application/json' });
    response.end(JSON.stringify(body));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  const close = (): Promise<void> => new Promise((resolve) => server.close(() => resolve()));
  servers.push({ close });
  return { baseUrl: `http://127.0.0.1:${port}/v1`, seen, close };
};

const DISCOVERED = {
  data: [
    { id: 'deepseek-flash', context_window: 1_000_000, display_name: 'Flash' },
    { id: 'example-pro', context_length: 128_000, description: 'Slow, thorough.' },
    { id: 'experimental_thing', context_length: 64_000 },
    { id: 'model_api/experimental_0630', context_length: 256_000 },
    { id: 'auto_model/best', context_length: 64_000 },
    { id: 'model_api/example-chat-flash-20251029', context_length: 32_000 },
  ],
};

const boot = async (home: string, config: Record<string, unknown>) => {
  const { plugins } = testProfile({ model: new FakeModel([]) });
  const kernel = await createKernel({ plugins: [...plugins, { plugin: modelSourceHttp, config }] });
  kernels.push(kernel);
  const session = await kernel.sessions.create({ cwd: '/w' });
  return { kernel, names: session.models().map((choice) => choice.name), models: session.models() };
};

const provider = (baseUrl: string, overrides: Record<string, unknown> = {}) => ({
  name: 'relay', baseUrl, plugin: modelPlugin, contextWindow: 200_000, ...overrides,
});

describe('model-source-http', () => {
  it('uses a per-model effort override before the provider-wide ladder', async () => {
    const home = await mkdtemp(join(tmpdir(), 'unagent-source-'));
    const endpointA = await endpoint(DISCOVERED);
    const { models } = await boot(home, {
      home,
      providers: [provider(endpointA.baseUrl, {
        effortLevels: ['low', 'high', 'max'],
        effortLevelsByModel: { 'example-pro': ['low', 'medium'] },
      })],
    });
    const byName = new Map(models.map((model) => [model.name, model]));
    expect(byName.get('example-pro')?.info?.effortLevels).toEqual(['low', 'medium']);
    expect(byName.get('deepseek-flash')?.info?.effortLevels).toEqual(['low', 'high', 'max']);
  });

  it('lists every model the endpoint serves, including routers and experiments', async () => {
    const home = await mkdtemp(join(tmpdir(), 'unagent-source-'));
    const endpointA = await endpoint(DISCOVERED);
    const { models, names } = await boot(home, { home, providers: [provider(endpointA.baseUrl, { apiKey: 'sk-relay' })] });

    expect(names).toEqual([
      'deepseek-flash',
      'example-pro',
      'experimental-thing',
      'model-api-experimental-0630',
      'auto-model-best',
      modelNameFor('model_api/example-chat-flash-20251029'),
    ]);
    // A name is what /model takes: lowercase, digits and dashes, and unique per id.
    expect(names.at(-1)).toMatch(/^[a-z][a-z0-9-]*$/);
    expect(names.at(-1)).not.toBe(modelNameFor('some-other-long-vendor-id-that-truncates'));
    expect(endpointA.seen.url).toBe('/v1/models');
    expect(endpointA.seen.authorization).toBe('Bearer sk-relay');
    expect(models.find((choice) => choice.name === 'deepseek-flash')).toMatchObject({ provider: 'relay', contextWindow: 1_000_000 });
    expect(models.find((choice) => choice.name === 'example-pro')).toMatchObject({ description: 'Slow, thorough.', contextWindow: 128_000 });
  });

  it('starts on the window the endpoint reports, not the placeholder a written-back entry carries', async () => {
    const home = await mkdtemp(join(tmpdir(), 'unagent-source-'));
    const endpointA = await endpoint({ data: [{ id: 'example-x', context_length: 128_000 }] });
    const { plugins } = testProfile({ model: new FakeModel([]) });
    const kernel = await createKernel({
      plugins: [...plugins, { plugin: modelSourceHttp, config: { home, providers: [provider(endpointA.baseUrl)] } }],
      // What `[selected_model] provider + model` becomes: the endpoint's config and a placeholder window.
      models: [{ name: 'example-x', provider: 'relay', description: '', contextWindow: 1_000_000, plugin: modelPlugin, config: { baseUrl: endpointA.baseUrl, model: 'example-x' }, info: { id: 'example-x' } }],
      selectedModel: 'example-x',
    });
    kernels.push(kernel);
    const session = await kernel.sessions.create({ cwd: '/w' });
    expect(session.info().contextLimit).toBe(128_000);
    expect(session.models().find((choice) => choice.name === 'example-x')).toMatchObject({ contextWindow: 128_000 });
  });

  it('keeps only what `allow` names', async () => {
    const home = await mkdtemp(join(tmpdir(), 'unagent-source-'));
    const endpointA = await endpoint(DISCOVERED);
    const { names } = await boot(home, { home, providers: [provider(endpointA.baseUrl, { allow: ['example-*'] })] });
    expect(names).toEqual(['example-pro']);
  });

  it('falls back to the cache when the endpoint is down, and to nothing when it never answered', async () => {
    const home = await mkdtemp(join(tmpdir(), 'unagent-source-'));
    const endpointA = await endpoint(DISCOVERED);
    await boot(home, { home, providers: [provider(endpointA.baseUrl)] });
    await endpointA.close();

    const offline = await boot(home, { home, providers: [provider(endpointA.baseUrl)] });
    expect(offline.names).toContain('deepseek-flash');

    const emptyHome = await mkdtemp(join(tmpdir(), 'unagent-source-'));
    const neverSeen = await boot(emptyHome, { home: emptyHome, providers: [provider(endpointA.baseUrl)] });
    expect(neverSeen.names).toEqual([]);
  });

  it('fails at startup, naming the provider, when its key is not in the environment', async () => {
    const home = await mkdtemp(join(tmpdir(), 'unagent-source-'));
    const { plugins } = testProfile({ model: new FakeModel([]) });
    await expect(createKernel({
      plugins: [...plugins, { plugin: modelSourceHttp, config: { home, providers: [provider('http://127.0.0.1:1/v1', { apiKeyEnv: 'UNAGENT_TEST_MISSING_KEY' })] } }],
    })).rejects.toThrow(/\[providers\.relay\].*UNAGENT_TEST_MISSING_KEY/);
  });

  it('answers 500 without taking the daemon down', async () => {
    const home = await mkdtemp(join(tmpdir(), 'unagent-source-'));
    const endpointA = await endpoint({ error: 'nope' }, 500);
    const { names } = await boot(home, { home, providers: [provider(endpointA.baseUrl)] });
    expect(names).toEqual([]);
  });
});
