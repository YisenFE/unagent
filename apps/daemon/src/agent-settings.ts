import { HarnessError, type PluginDefinition } from '@unagent/contracts';
import type { AgentCatalog, CatalogCapability, CatalogPreset } from '@unagent/kernel';
import type { ModelEntry } from './model-settings.ts';

/**
 * What a collaborating agent may be composed from besides the models in
 * `[models.<name>]`. Every entry names a built-in plugin; nothing here comes
 * from a model.
 *
 *   [capabilities.shell]
 *   description = "Run shell commands."
 *   plugins = ["tools-shell"]
 *
 *   [presets.reviewer]
 *   description = "Reviews a change and reports problems."
 *   model = "deepseek"
 *   prompt = "You review code. Report problems; do not edit files."
 *   trusted = true
 */

export interface AgentExtras {
  capabilities: CatalogCapability[];
  presets: CatalogPreset[];
}

const fail = (file: string, message: string): never => {
  throw new HarnessError('config_invalid', `${file}: ${message}`);
};

const table = (file: string, value: unknown, path: string): Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail(file, `[${path}] must be a table`);
  return value as Record<string, unknown>;
};

const text = (file: string, entry: Record<string, unknown>, key: string, path: string, required: boolean): string | undefined => {
  const value = entry[key];
  if (value === undefined && !required) return undefined;
  if (typeof value !== 'string' || value === '') fail(file, `${path}.${key} must be a non-empty string`);
  return value as string;
};

const names = (file: string, value: unknown, path: string): string[] => {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || item === '')) fail(file, `${path} must be a list of names`);
  return value as string[];
};

const plugin = (file: string, builtins: Record<string, PluginDefinition<unknown>>, name: string, path: string): PluginDefinition<unknown> =>
  builtins[name] ?? fail(file, `${path}: "${name}" is not a built-in plugin`);

const readCapabilities = (file: string, raw: unknown, builtins: Record<string, PluginDefinition<unknown>>): CatalogCapability[] =>
  Object.entries(raw === undefined ? {} : table(file, raw, 'capabilities')).map(([name, value]) => {
    const path = `capabilities.${name}`;
    const entry = table(file, value, path);
    const description = text(file, entry, 'description', path, true) as string;
    const plugins = names(file, entry.plugins, `${path}.plugins`);
    if (plugins.length === 0) fail(file, `${path}.plugins must name at least one plugin`);
    return { name, description, plugins: plugins.map((use) => ({ plugin: plugin(file, builtins, use, `${path}.plugins`) })) };
  });

const readPresets = (file: string, raw: unknown): CatalogPreset[] =>
  Object.entries(raw === undefined ? {} : table(file, raw, 'presets')).map(([name, value]) => {
    const path = `presets.${name}`;
    const entry = table(file, value, path);
    if (entry.trusted !== undefined && typeof entry.trusted !== 'boolean') fail(file, `${path}.trusted must be true or false`);
    const model = text(file, entry, 'model', path, false);
    const prompt = text(file, entry, 'prompt', path, false);
    const add = names(file, entry.add, `${path}.add`);
    return {
      name,
      description: text(file, entry, 'description', path, true) as string,
      ...(model === undefined ? {} : { model }),
      ...(add.length === 0 ? {} : { add }),
      ...(prompt === undefined ? {} : { prompt }),
      ...(entry.trusted === true ? { trusted: true } : {}),
    };
  });

/** `[subagents]` was the earlier name; say where each part went instead of ignoring it. */
export const rejectOldSubagents = (file: string, raw: unknown): void => {
  if (raw === undefined) return;
  fail(file, '[subagents] was replaced: put each model in its own [models.<name>] table (with plugin and description), presets in [presets.<name>] and capabilities in [capabilities.<name>]');
};

/** `[capabilities]` and `[presets]`; undefined when the file has neither. Names and references are checked when the kernel loads the catalog. */
export const readAgentExtras = (file: string, root: Record<string, unknown>, builtins: Record<string, PluginDefinition<unknown>>): AgentExtras | undefined => {
  if (root.capabilities === undefined && root.presets === undefined) return undefined;
  return { capabilities: readCapabilities(file, root.capabilities, builtins), presets: readPresets(file, root.presets) };
};

/**
 * What start_agent composes from: every configured model (described for the
 * main agent), plus capabilities and presets. Undefined only when there is
 * nothing to choose at all (no model, capability or preset). A single usable
 * model is enough: it is the main session's own model and can back a
 * role-specialized collaborator via `profile.prompt`.
 */
export const agentCatalog = (
  settings: { models: readonly ModelEntry[]; agents?: AgentExtras }, builtins: Record<string, PluginDefinition<unknown>>,
): AgentCatalog | undefined => {
  const capabilities = settings.agents?.capabilities ?? [];
  const presets = settings.agents?.presets ?? [];
  if (settings.models.length === 0 && capabilities.length + presets.length === 0) return undefined;
  return {
    models: settings.models.map((model) => ({
      name: model.name,
      description: model.description !== '' ? model.description : `${model.plugin} ${typeof model.config.model === 'string' ? model.config.model : ''}`.trim(),
      plugin: { plugin: builtins[model.plugin] as PluginDefinition<unknown>, config: model.config },
    })),
    capabilities,
    presets,
  };
};
