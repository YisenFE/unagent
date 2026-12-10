import { describe, expect, it } from 'vitest';
import { restartRequiredSettingsText } from '../src/settings-policy.ts';

const base = `
[model]
base_url = "https://example.test"
model = "m"
api_key = "sk-test"

[approval]
mode = "read-only"
allow_tools = ["read_file"]

[agent]
max_steps = 12
`;

describe('restartRequiredSettingsText', () => {
  it('ignores keys reloaded for new sessions and TOML comments/order-insensitive values', () => {
    const changed = `# comment
[agent]
script_hint_after = 2
max_script_calls = 4
max_steps = 12

[approval]
mode = "read-only"
allow_tools = ["read_file"]

[model]
api_key = "sk-test"
model = "m"
base_url = "https://example.test"
`;
    expect(restartRequiredSettingsText(changed)).toBe(restartRequiredSettingsText(base));
  });

  it('ignores max_steps changes because they apply to new sessions', () => {
    const changed = base.replace('max_steps = 12', 'max_steps = 13');
    expect(restartRequiredSettingsText(changed)).toBe(restartRequiredSettingsText(base));
  });

  it('ignores approval.mode changes because it is seeded per session', () => {
    const changed = base.replace('mode = "read-only"', 'mode = "allow-all"');
    expect(restartRequiredSettingsText(changed)).toBe(restartRequiredSettingsText(base));
  });

  it('keeps approval allow/deny list changes restart-required', () => {
    const changed = base.replace('allow_tools = ["read_file"]', 'allow_tools = ["read_file", "grep"]');
    expect(restartRequiredSettingsText(changed)).not.toBe(restartRequiredSettingsText(base));
  });
});
