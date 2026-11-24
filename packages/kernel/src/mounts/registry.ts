import { CONTEXT_CONTRACTS, HarnessError, type MountablePlugin, type MountSlot, type PluginEntry } from '@unagent/contracts';
import { requireContract } from '../host/contracts.ts';
import { loadPlugins } from '../host/plugin-host.ts';
import type { Scope } from '../host/scope.ts';
import { assertAgentLoop } from '../session/turn.ts';
import { NO_COMMANDS } from './table.ts';
import { createToolRegistry, isToolName } from '../tools/registry.ts';

/** A registered plugin after one trial load: its config is valid and its slot and tools are known. */
export interface PreparedMount {
  name: string;
  slot: MountSlot;
  description: string;
  /** Tool names a `tools` plugin registers. */
  tools: string[];
  entry: PluginEntry;
  /** Set for a model-written plugin from the store: the exact version loaded. */
  stored?: { version: number; sha256: string };
}

/** The plugins agents may load at runtime, by name. */
export interface MountRegistry {
  get(name: string): PreparedMount | undefined;
  list(): PreparedMount[];
}

export const EMPTY_MOUNTS: MountRegistry = { get: () => undefined, list: () => [] };

const NAME = /^[a-z][a-z0-9-]{0,31}$/;
const invalid = (message: string): HarnessError => new HarnessError('config_invalid', `loadable plugin ${message}`);

/** The slot a plugin fills, from what it provides; a loadable plugin may replace the loop or the context, nothing else. */
const slotOf = (mount: MountablePlugin): MountSlot => {
  const provides = mount.plugin.plugin.provides ?? [];
  if (provides.length === 0) return 'tools';
  const [key] = provides;
  if (provides.length > 1 || (key !== 'agentLoop' && key !== 'context')) {
    throw invalid(`"${mount.name}" provides ${provides.join(', ')}; a plugin loaded at runtime may provide only agentLoop or context, or add tools`);
  }
  return key;
};

/** Loads the plugin once into a throwaway scope and checks what it provided. */
const trialLoad = async (profile: Scope, mount: MountablePlugin, slot: MountSlot, modelVisible: readonly string[]): Promise<string[]> => {
  const scope = profile.fork(`mount-check/${mount.name}`);
  try {
    const tools = createToolRegistry();
    scope.provide('tools', tools);
    scope.provide('commands', NO_COMMANDS);
    await loadPlugins(scope, [mount.plugin]);
    if (slot === 'agentLoop') assertAgentLoop(scope.tryGet('agentLoop'));
    if (slot === 'context') {
      const context = requireContract('context', scope.tryGet('context'), CONTEXT_CONTRACTS, ['project'], '');
      const missing = modelVisible.filter((name) => !(context.projects ?? []).includes(name));
      if (missing.length > 0) throw invalid(`"${mount.name}" does not project the model-visible events ${missing.join(', ')}`);
    }
    const names = tools.list().map((tool) => tool.name);
    const bad = names.find((tool) => !isToolName(`${mount.name}.${tool}`));
    if (bad !== undefined) throw invalid(`"${mount.name}": tool name "${mount.name}.${bad}" is too long or invalid`);
    return names;
  } finally {
    await scope.dispose();
  }
};

const check = (mount: MountablePlugin, seen: Set<string>): void => {
  if (!NAME.test(mount.name)) throw invalid(`name "${mount.name}" must be lowercase letters, digits and dashes`);
  if (seen.has(mount.name)) throw invalid(`"${mount.name}" is registered twice`);
  seen.add(mount.name);
  const { plugin } = mount.plugin;
  // A log with events of a plugin that was unloaded could no longer be read, so such plugins stay in the profile.
  if ((plugin.events ?? []).length > 0 || plugin.recover !== undefined) throw invalid(`"${mount.name}" defines session events; add it to the profile instead`);
};

/**
 * Validates the registered plugins at startup, so a bad entry fails when the
 * daemon starts, not when a model picks it. `modelVisible` are the profile's
 * model-visible plugin events, which a replacement context must project.
 */
export const prepareMounts = async (profile: Scope, mountable: readonly MountablePlugin[], modelVisible: readonly string[]): Promise<MountRegistry> => {
  const seen = new Set<string>();
  const prepared = new Map<string, PreparedMount>();
  for (const mount of mountable) {
    check(mount, seen);
    const slot = slotOf(mount);
    const tools = await trialLoad(profile, mount, slot, modelVisible);
    const description = mount.description ?? mount.plugin.plugin.description ?? '';
    prepared.set(mount.name, { name: mount.name, slot, description, tools, entry: mount.plugin });
  }
  return { get: (name) => prepared.get(name), list: () => [...prepared.values()] };
};
