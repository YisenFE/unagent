import { HarnessError, type PluginDefinition } from '@unagent/contracts';
import type { CatalogCapability, CatalogModel, CatalogPreset, SubagentCatalog } from '@unagent/kernel';

/**
 * `[subagents]` in settings.toml: what the main agent may compose a subagent
 * from. Every entry names a built-in plugin; nothing here comes from a model.
 *
 *   [subagents.models.claude]
 *   plugin = "model-anthropic"
 *   description = "Strong at writing and refactoring code."
 *   model = "claude-opus-5-5"
 *   api_key_env = "ANTHROPIC_API_KEY"
 *
 *   [subagents.capabilities.shell]
 *   description = "Run shell commands."
 *   plugins = ["tools-shell"]
 *
 *   [subagents.presets.reviewer]
 *   description = "Reviews a change and reports problems."
 *   model = "deepseek"
 *   prompt = "You review code. Report problems; do not edit files."
 *   trusted = true
 */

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

/** snake_case keys of the file to the camelCase config keys plugins read. */
const camel = (key: string): string => key.replace(/_([a-z])/g, (_match, letter: string) => letter.toUpperCase());

const plugin = (file: string, builtins: Record<string, PluginDefinition<unknown>>, name: string, path: string): PluginDefinition<unknown> =>
  builtins[name] ?? fail(file, `${path}: "${name}" is not a built-in plugin`);

const readModels = (file: string, raw: unknown, builtins: Record<string, PluginDefinition<unknown>>): CatalogModel[] =>
  Object.entries(raw === undefined ? {} : table(file, raw, 'subagents.models')).map(([name, value]) => {
    const path = `subagents.models.${name}`;
    const entry = table(file, value, path);
    const config: Record<string, unknown> = {};
    // Everything except these two keys is the plugin's own config; the plugin validates it at startup.
    for (const [key, item] of Object.entries(entry)) if (key !== 'plugin' && key !== 'description') config[camel(key)] = item;
    return {
      name,
      description: text(file, entry, 'description', path, true) as string,
      plugin: { plugin: plugin(file, builtins, text(file, entry, 'plugin', path, true) as string, `${path}.plugin`), config },
    };
  });

const readCapabilities = (file: string, raw: unknown, builtins: Record<string, PluginDefinition<unknown>>): CatalogCapability[] =>
  Object.entries(raw === undefined ? {} : table(file, raw, 'subagents.capabilities')).map(([name, value]) => {
    const path = `subagents.capabilities.${name}`;
    const entry = table(file, value, path);
    const plugins = names(file, entry.plugins, `${path}.plugins`);
    if (plugins.length === 0) fail(file, `${path}.plugins must name at least one plugin`);
    return { name, description: text(file, entry, 'description', path, true) as string, plugins: plugins.map((use) => ({ plugin: plugin(file, builtins, use, `${path}.plugins`) })) };
  });

const readPresets = (file: string, raw: unknown): CatalogPreset[] =>
  Object.entries(raw === undefined ? {} : table(file, raw, 'subagents.presets')).map(([name, value]) => {
    const path = `subagents.presets.${name}`;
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

/** Parses `[subagents]`; undefined when the file has none. Names and references are checked when the kernel loads the catalog. */
export const readSubagents = (file: string, raw: unknown, builtins: Record<string, PluginDefinition<unknown>>): SubagentCatalog | undefined => {
  if (raw === undefined) return undefined;
  const root = table(file, raw, 'subagents');
  const unknown = Object.keys(root).filter((key) => !['models', 'capabilities', 'presets'].includes(key));
  if (unknown.length > 0) fail(file, `[subagents] has unknown keys: ${unknown.join(', ')} (use models, capabilities, presets)`);
  return { models: readModels(file, root.models, builtins), capabilities: readCapabilities(file, root.capabilities, builtins), presets: readPresets(file, root.presets) };
};

/** True when a subagent model has its key written in the file. */
export const hasInlineKey = (catalog: SubagentCatalog | undefined): boolean =>
  (catalog?.models ?? []).some((entry) => (entry.plugin.config as Record<string, unknown> | undefined)?.apiKey !== undefined);
