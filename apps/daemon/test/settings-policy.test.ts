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
deny_tools = ["shell"]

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
deny_tools = ["shell"]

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

  it('ignores every approval change (mode and lists) because the baseline is per session', () => {
    const changed = base
      .replace('mode = "read-only"', 'mode = "allow-all"')
      .replace('allow_tools = ["read_file"]', 'allow_tools = ["read_file", "grep"]')
      .replace('deny_tools = ["shell"]', 'deny_tools = ["shell", "rm"]');
    expect(restartRequiredSettingsText(changed)).toBe(restartRequiredSettingsText(base));
  });

  it('keeps process-level settings such as the model endpoint restart-required', () => {
    const changed = base.replace('base_url = "https://example.test"', 'base_url = "https://other.test"');
    expect(restartRequiredSettingsText(changed)).not.toBe(restartRequiredSettingsText(base));
  });

  it('ignores mcp server changes because the shared hub reconciles them per new session', () => {
    const withMcp = `${base}
[mcp.servers.notes]
command = "notes-mcp"
`;
    const changed = `${base}
[mcp.servers.notes]
command = "notes-mcp-v2"

[mcp.servers.web]
url = "https://mcp.example.test"
`;
    expect(restartRequiredSettingsText(changed)).toBe(restartRequiredSettingsText(withMcp));
  });

  it('ignores presets/capabilities because the catalog is resolved per session', () => {
    const withCatalog = `${base}
[presets.reviewer]
description = "Review"

[capabilities.shell]
description = "Shell"
plugins = ["tools-shell"]
`;
    const changed = `${base}
[presets.reviewer]
description = "Review again"

[presets.writer]
description = "Write"

[capabilities.shell]
description = "Shell"
plugins = ["tools-shell"]
`;
    expect(restartRequiredSettingsText(changed)).toBe(restartRequiredSettingsText(withCatalog));
  });
});
