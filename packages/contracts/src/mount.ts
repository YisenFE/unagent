import type { JsonSchema } from './ids.ts';
import type { PluginEntry } from './plugin.ts';
import type { PluginSourceSpec, StoredPluginInfo, StoredPluginKind } from './plugin-store.ts';

/**
 * What a mounted plugin fills. `tools`: adds tools (and stage hooks) that the
 * model calls through `plugin_call`. `agentLoop` and `context`: replaces the
 * profile's implementation from the next turn on; unloading falls back to the
 * profile's, so the slot is never empty.
 */
export type MountSlot = 'tools' | 'agentLoop' | 'context';
export const MOUNT_SLOTS: readonly MountSlot[] = ['tools', 'agentLoop', 'context'];

/** A plugin the operator registered as loadable into a running agent. Nothing here comes from a model. */
export interface MountablePlugin {
  /** Lowercase letters, digits and dashes; logged in mount events, so resume finds the plugin again. */
  name: string;
  /** When an agent should load it; defaults to the plugin's own `description`. */
  description?: string;
  plugin: PluginEntry;
}

export interface MountedTool {
  name: string;
  description: string;
  input: JsonSchema;
}

/** A registered plugin as an agent sees it. */
export interface MountableInfo {
  name: string;
  slot: MountSlot;
  description: string;
  /** Tool names a `tools` plugin adds; empty for the other slots. */
  tools: string[];
  /** Loaded into this agent (possibly waiting for the turn to end). */
  loaded: boolean;
}

/** A plugin loaded into one agent. */
export interface MountView {
  name: string;
  slot: MountSlot;
  /** What `plugin_call` accepts for a `tools` plugin; empty for the other slots. */
  tools: MountedTool[];
  /** True while a loop or context change waits for the running turn to end. */
  pending: boolean;
  /** Set for a saved (model-written) plugin. */
  version?: number;
}

/** Given only to the kernel's plugin_* tools; acts on the calling agent. Every change is logged. */
export interface MountHandle {
  registered(): MountableInfo[];
  mounted(): MountView[];
  /** Loads a registered plugin; a loop or context replaces the current one when the turn ends. */
  load(name: string, pin?: { version: number; sha256: string }): Promise<MountView>;
  /** Unloads a plugin this agent loaded; the profile's plugins cannot be unloaded. */
  unload(name: string): Promise<void>;
  /** Saved model-written plugins whose name, description or whenToUse contain every word of `query`. */
  search(query?: string, kind?: StoredPluginKind): Promise<StoredPluginInfo[]>;
  /** Saves a new plugin version; it is not loaded. */
  save(spec: PluginSourceSpec): Promise<StoredPluginInfo>;
}
