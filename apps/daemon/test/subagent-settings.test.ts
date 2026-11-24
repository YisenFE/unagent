import { createKernel } from '@unagent/kernel';
import { FakeModel, testProfile } from '@unagent/testkit';
import { describe, expect, it } from 'vitest';
import { BUILTIN_PLUGINS, parseSettings } from '../src/index.ts';
import { readSubagents } from '../src/subagent-settings.ts';

const MODEL = '[model]\nbase_url = "https://api.deepseek.com"\nmodel = "deepseek-flash"\napi_key_env = "DS_KEY"\n';

const SUBAGENTS = `
[subagents.models.claude]
plugin = "model-anthropic"
description = "Strong at writing code."
model = "claude-opus-5-5"
api_key_env = "UNAGENT_TEST_ANTHROPIC_KEY"
effort = "high"

[subagents.capabilities.shell]
description = "Run shell commands."
plugins = ["tools-shell"]

[subagents.presets.builder]
description = "Writes code on Claude."
model = "claude"
add = ["shell"]
prompt = "You write code."
trusted = true
`;

describe('[subagents] in settings.toml', () => {
  it('maps entries to built-in plugins, passing other keys as camelCase plugin config', () => {
    const settings = parseSettings('s.toml', MODEL + SUBAGENTS);
    const catalog = settings.subagents;
    expect(catalog?.models?.[0]).toMatchObject({ name: 'claude', description: 'Strong at writing code.', plugin: { config: { model: 'claude-opus-5-5', apiKeyEnv: 'UNAGENT_TEST_ANTHROPIC_KEY', effort: 'high' } } });
    expect(catalog?.models?.[0]?.plugin.plugin).toBe(BUILTIN_PLUGINS['model-anthropic']);
    expect(catalog?.capabilities?.[0]?.plugins[0]?.plugin).toBe(BUILTIN_PLUGINS['tools-shell']);
    expect(catalog?.presets).toEqual([{ name: 'builder', description: 'Writes code on Claude.', model: 'claude', add: ['shell'], prompt: 'You write code.', trusted: true }]);
    expect(parseSettings('s.toml', MODEL).subagents).toBeUndefined();
  });

  it('rejects unknown plugins, missing descriptions and unknown sections with the key path', () => {
    expect(() => readSubagents('s.toml', { models: { x: { plugin: 'nope', description: 'd' } } }, BUILTIN_PLUGINS)).toThrow('subagents.models.x.plugin: "nope" is not a built-in plugin');
    expect(() => readSubagents('s.toml', { capabilities: { web: { plugins: ['tools-fs'] } } }, BUILTIN_PLUGINS)).toThrow('subagents.capabilities.web.description must be a non-empty string');
    expect(() => readSubagents('s.toml', { agents: {} }, BUILTIN_PLUGINS)).toThrow('[subagents] has unknown keys: agents');
  });

  it('is checked when the kernel loads: a missing key fails at startup, not when the model picks the entry', async () => {
    delete process.env.UNAGENT_TEST_ANTHROPIC_KEY;
    const catalog = parseSettings('s.toml', MODEL + SUBAGENTS).subagents;
    const { plugins } = testProfile({ model: new FakeModel() });
    await expect(createKernel({ plugins, ...(catalog === undefined ? {} : { subagents: catalog }) })).rejects.toThrow('environment variable UNAGENT_TEST_ANTHROPIC_KEY is not set');
    process.env.UNAGENT_TEST_ANTHROPIC_KEY = 'test-key';
    const kernel = await createKernel({ plugins, ...(catalog === undefined ? {} : { subagents: catalog }) });
    await kernel.dispose();
    delete process.env.UNAGENT_TEST_ANTHROPIC_KEY;
  });
});
