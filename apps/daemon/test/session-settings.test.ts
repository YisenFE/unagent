import { describe, expect, it } from 'vitest';
import { parseSettings } from '../src/settings.ts';
import { sessionConfigFromSettings } from '../src/session-settings.ts';

const MODEL = '[model]\nbase_url = "https://api.deepseek.com"\nmodel = "deepseek-flash"\napi_key = "sk-secret"\n';
const parse = (text: string) => parseSettings('s.toml', text);

describe('sessionConfigFromSettings', () => {
  it('maps [agent] max_steps to maxSteps and omits the key when unset', () => {
    const configured = sessionConfigFromSettings(parse(`${MODEL}\n[agent]\nmax_steps = 200\n`));
    expect(configured.maxSteps).toBe(200);
    expect(Object.keys(configured).sort()).toEqual(['approvalMode', 'maxSteps']);

    const absent = sessionConfigFromSettings(parse(MODEL));
    expect(absent.maxSteps).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(absent, 'maxSteps')).toBe(false);
    expect(Object.keys(absent)).toEqual(['approvalMode']);
    expect(absent).toEqual({ approvalMode: 'read-only' });
  });

  it.each(['ask', 'read-only', 'allow-all'])('maps approval.mode "%s" to approvalMode', (mode) => {
    const result = sessionConfigFromSettings(parse(`${MODEL}\n[approval]\nmode = "${mode}"\n`));
    expect(result.approvalMode).toBe(mode);
  });

  it('returns a fresh partial that carries only maxSteps and approvalMode', () => {
    const settings = parse(`${MODEL}
[agent]
max_steps = 200
max_script_calls = 4
script_hint_after = 2

[approval]
mode = "ask"
allow_tools = ["read_file"]
deny_tools = ["shell"]

[mcp.servers.github]
command = "npx"
args = ["-y", "server-github"]
`);
    expect(settings.maxSteps).toBe(200);
    expect(settings.models).toHaveLength(1);
    expect(settings.mcp).toHaveLength(1);

    const first = sessionConfigFromSettings(settings);
    const second = sessionConfigFromSettings(settings);
    expect(first).not.toBe(second);
    expect(first).toEqual({ maxSteps: 200, approvalMode: 'ask' });
    expect(Object.keys(first).sort()).toEqual(['approvalMode', 'maxSteps']);

    // Process-level and plugin-only operator settings must not leak into the session partial.
    for (const key of [
      'maxScriptCalls',
      'scriptHintEvery',
      'models',
      'selectedModel',
      'providers',
      'mcp',
      'memory',
      'agents',
      'approval',
    ] as const) {
      expect(first).not.toHaveProperty(key);
    }

    // Each call builds an independent partial; mutating one cannot affect the source or another call.
    first.maxSteps = null;
    expect(second.maxSteps).toBe(200);
    expect(sessionConfigFromSettings(settings).maxSteps).toBe(200);
  });
});
