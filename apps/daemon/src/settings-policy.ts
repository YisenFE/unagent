import { readFile } from 'node:fs/promises';
import { parse } from 'smol-toml';
import { hashText } from '@unagent/protocol';

/**
 * Settings keys that are re-read when a new session is created and captured in
 * its session/created event. Changing them must not restart a shared daemon.
 */
export const SESSION_RELOADABLE_SETTING_PATHS = [
  ['agent', 'max_script_calls'],
  ['agent', 'script_hint_after'],
] as const;

const stableStringify = (value: unknown): string => {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const record = value as Record<string, unknown>;
  const entries = Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`);
  return `{${entries.join(',')}}`;
};

/** Parses settings and removes keys whose new value only has to apply to future sessions. */
export const restartRequiredSettingsText = (text: string): string => {
  const parsed = parse(text) as Record<string, unknown>;
  const agent = parsed.agent;
  if (agent !== null && typeof agent === 'object' && !Array.isArray(agent)) {
    const table = agent as Record<string, unknown>;
    delete table.max_script_calls;
    delete table.script_hint_after;
    if (Object.keys(table).length === 0) delete parsed.agent;
  }
  return stableStringify(parsed);
};

/** Hash compared by launchers. Returns null when the current file cannot be parsed/read. */
export const restartRequiredSettingsHash = async (path: string): Promise<string | null> => {
  try {
    return hashText(restartRequiredSettingsText(await readFile(path, 'utf8')));
  } catch {
    return null;
  }
};
