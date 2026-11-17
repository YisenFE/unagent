import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { HarnessError, type PluginDefinition, type PluginEntry } from '@unagent/contracts';
import { approvalAuto } from '@unagent/plugin-approval-auto';
import { approvalClient } from '@unagent/plugin-approval-client';
import { modelOpenAiCompat } from '@unagent/plugin-model-openai-compat';
import { storeJsonl } from '@unagent/plugin-store-jsonl';
import { toolsFs } from '@unagent/plugin-tools-fs';
import { toolsShell } from '@unagent/plugin-tools-shell';
import { validatorAjv } from '@unagent/plugin-validator-ajv';

/** Plugins a profile file may reference by name. */
export const BUILTIN_PLUGINS: Record<string, PluginDefinition<unknown>> = {
  'approval-auto': approvalAuto,
  'approval-client': approvalClient,
  'model-openai-compat': modelOpenAiCompat,
  'store-jsonl': storeJsonl,
  'tools-fs': toolsFs,
  'tools-shell': toolsShell,
  'validator-ajv': validatorAjv,
} as Record<string, PluginDefinition<unknown>>;

/** Default profile: JSONL store under the data dir, model from UNAGENT_* env vars, client approvals. */
export const defaultProfile = (dataDir: string, env: NodeJS.ProcessEnv): PluginEntry[] => [
  { plugin: storeJsonl, config: { dir: join(dataDir, 'sessions') } },
  {
    plugin: modelOpenAiCompat,
    config: { baseUrl: env.UNAGENT_MODEL_BASE_URL, model: env.UNAGENT_MODEL, apiKeyEnv: env.UNAGENT_API_KEY_ENV ?? 'OPENAI_API_KEY' },
  },
  { plugin: approvalClient },
  { plugin: validatorAjv },
  { plugin: toolsFs },
  { plugin: toolsShell },
];

/** Profile file: `{ "plugins": [{ "use": "tools-fs", "config": {} }, ...] }`. */
export const loadProfileFile = async (path: string): Promise<PluginEntry[]> => {
  const parsed = JSON.parse(await readFile(path, 'utf8')) as { plugins?: { use?: unknown; config?: unknown }[] };
  if (!Array.isArray(parsed.plugins)) throw new HarnessError('config_invalid', `${path}: "plugins" must be an array`);
  return parsed.plugins.map((entry, index) => {
    const plugin = typeof entry.use === 'string' ? BUILTIN_PLUGINS[entry.use] : undefined;
    if (plugin === undefined) throw new HarnessError('config_invalid', `${path}: plugins[${index}].use is not a known plugin`);
    return { plugin, config: entry.config };
  });
};
