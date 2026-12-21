import { DEFAULT_CONTEXT_WINDOW, PLACEHOLDER_KEY } from './model-settings.ts';

/** A JSON string literal is a valid TOML basic string. */
const quote = (value: string): string => JSON.stringify(value);
const list = (values: readonly string[]): string => `[${values.map(quote).join(', ')}]`;

export interface TemplateValues {
  baseUrl: string;
  model: string;
  apiKey?: string;
  apiKeyEnv?: string;
  headers?: Record<string, string>;
  contextWindow: number;
  reasoningEffort?: string;
  thinking?: string;
  mode: string;
  allowTools: readonly string[];
  denyTools: readonly string[];
}

export const DEFAULT_VALUES: TemplateValues = {
  baseUrl: 'https://api.deepseek.com',
  model: 'deepseek-flash',
  apiKey: PLACEHOLDER_KEY,
  contextWindow: DEFAULT_CONTEXT_WINDOW,
  reasoningEffort: 'high',
  mode: 'read-only',
  allowTools: [],
  denyTools: [],
};

const keyLine = (values: TemplateValues): string =>
  values.apiKeyEnv !== undefined && values.apiKey === undefined
    ? `api_key_env = ${quote(values.apiKeyEnv)}`
    : `api_key = ${quote(values.apiKey ?? PLACEHOLDER_KEY)}`;

const optionalLine = (key: string, value: string | undefined, example: string): string =>
  value === undefined ? `# ${key} = ${quote(example)}` : `${key} = ${quote(value)}`;

/** Commented settings file; also used to convert an earlier settings.json. */
export const renderSettings = (values: TemplateValues = DEFAULT_VALUES): string => {
  const headers = Object.entries(values.headers ?? {});
  return [
    '# unAgent settings. The daemon reads this file at startup; `pnpm tui` restarts it when the file changes.',
    '',
    '[model]',
    '# Any OpenAI-compatible chat completions endpoint.',
    `base_url = ${quote(values.baseUrl)}`,
    `model = ${quote(values.model)}`,
    '# Put the key here, or replace this line with: api_key_env = "NAME_OF_ENV_VAR"',
    keyLine(values),
    '# context_window: omit for the built-in 1,000,000 default; set explicitly for smaller windows.',
    values.contextWindow === DEFAULT_CONTEXT_WINDOW ? '# context_window = 1000000' : `context_window = ${values.contextWindow}`,
    '# Thinking strength, sent as reasoning_effort (DeepSeek: "low", "high", "max").',
    optionalLine('reasoning_effort', values.reasoningEffort, 'high'),
    '# "enabled" or "disabled"; unset uses the provider default (DeepSeek: enabled).',
    optionalLine('thinking', values.thinking, 'enabled'),
    ...(headers.length === 0 ? [] : ['', '[model.headers]', ...headers.map(([name, value]) => `${quote(name)} = ${quote(value)}`)]),
    '',
    '[approval]',
    '# "ask": confirm every tool call. "read-only": read tools run without asking.',
    '# "allow-all": never ask; file tools and shell reach the whole machine (critical rm still asks).',
    `mode = ${quote(values.mode)}`,
    '# Tools that always run without asking, and tools that are always denied (deny wins).',
    `allow_tools = ${list(values.allowTools)}`,
    `deny_tools = ${list(values.denyTools)}`,
    '# Critical-path rm/rmdir (root, system dirs, home, cwd parents) still asks under allow-all.',
    '# Set true to skip that guard too; or use UNAGENT_ALLOW_CRITICAL_REMOVAL=1 for one run.',
    '# allow_critical_removal = false',
    '# Recommended sandboxed yolo: keep prompts off but confine shell/files to cwd.',
    '# sandbox = "on"',
    '# fs_scope = "workspace"',
    '',
    '[sandbox]',
    '# "auto" uses the OS sandbox for non-allow-all shell calls; "off" runs the native shell.',
    'mode = "auto"',
    'network = false',
    'writable = []',
    '',
    '[memory]',
    '# Cross-session memory. mode is "off", "manual", "assist" or "auto" (default "manual").',
    'mode = "manual"',
    '# Inject recalled memories into the prompt and register the memory tools.',
    'use_memories = true',
    'register_tools = true',
    '# Maximum characters of the injected memory section (1000..100000).',
    'max_section_chars = 12000',
    '',
    '[memory.extraction]',
    '# Read idle past sessions and turn them into candidate memory records.',
    'enabled = false',
    'max_session_age_days = 30',
    '# Fractional hours are allowed; 0..168.',
    'min_session_idle_hours = 6',
    'max_sessions_per_tick = 2',
    'redact_secrets = true',
    '',
    '[memory.consolidation]',
    '# Merge and compact stored records on a cooldown.',
    'enabled = false',
    'max_records = 128',
    'cooldown_minutes = 60',
    'summary_max_chars = 10000',
    '',
    '# MCP servers. A local one runs in the OS sandbox with network; a remote one is reached',
    '# over HTTP. Their tools reach the model as <server>.<tool>, and /mcp lists them.',
    '# [mcp.servers.notes]',
    '# command = "npx"',
    '# args = ["-y", "notes-server"]',
    '# [mcp.servers.notes.env]',
    '# NOTES_TOKEN = "${NOTES_TOKEN}"',
    '',
  ].join('\n');
};

import { SETTINGS_REFERENCE_TEMPLATE } from './settings-reference.ts';

/** First-run reference template; see settings-reference.ts for the full documented configuration. */
export const SETTINGS_TEMPLATE = SETTINGS_REFERENCE_TEMPLATE;
