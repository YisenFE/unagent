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
    '# "ask": confirm every tool call. "read-only": read tools run without asking. "allow-all": never ask.',
    `mode = ${quote(values.mode)}`,
    '# Tools that always run without asking, and tools that are always denied (deny wins).',
    `allow_tools = ${list(values.allowTools)}`,
    `deny_tools = ${list(values.denyTools)}`,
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

export const SETTINGS_TEMPLATE = renderSettings();
