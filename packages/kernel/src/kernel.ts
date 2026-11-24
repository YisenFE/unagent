import { MULTIAGENT_CONTRACTS, type MountablePlugin, type PluginEntry } from '@unagent/contracts';
import { requireContract } from './host/contracts.ts';
import { CommandBus } from './bus/command-bus.ts';
import { createCommandRegistry } from './commands/registry.ts';
import { loadPlugins } from './host/plugin-host.ts';
import { checkProfile, type PluginEventRegistry } from './host/profile-check.ts';
import { Scope } from './host/scope.ts';
import { prepareCatalog, type AgentCatalog } from './session/catalog.ts';
import { SessionManager } from './session/manager.ts';
import { DEFAULT_SESSION_CONFIG, type SessionConfig } from './session/session.ts';
import { createToolRegistry } from './tools/registry.ts';
import { EMPTY_MOUNTS, prepareMounts, type MountRegistry } from './mounts/registry.ts';
import { MOUNT_TOOLS, STORE_TOOLS } from './mounts/tools.ts';
import { PLUGIN_RUNNER_CONTRACTS, PLUGIN_STORE_CONTRACTS } from '@unagent/contracts';

export type { CatalogCapability, CatalogModel, CatalogPreset, AgentCatalog } from './session/catalog.ts';

export interface KernelOptions {
  plugins: readonly PluginEntry[];
  /** Models, capabilities and presets a subagent may be composed from. Only names reach the model. */
  subagents?: AgentCatalog;
  /** Plugins an agent may load, replace and unload while it runs (plugin_load). Operator-chosen; only names reach the model. */
  mountable?: readonly MountablePlugin[];
  session?: Partial<SessionConfig>;
  now?: () => number;
}

export interface Kernel {
  root: Scope;
  profile: Scope;
  sessions: SessionManager;
  bus: CommandBus;
  events: PluginEventRegistry;
  dispose(): Promise<void>;
}

/**
 * root (commands) -> profile (plugins, tool table) -> session. Every capability,
 * including workspace and prompt, comes from a profile plugin.
 */
export const createKernel = async (options: KernelOptions): Promise<Kernel> => {
  const root = new Scope('root');
  root.defer(root.provide('commands', createCommandRegistry()));
  const profile = root.fork('profile');
  // Each profile has its own tool table, so a plugin's tools reach only the sessions of its profile.
  profile.defer(profile.provide('tools', createToolRegistry()));
  let events: PluginEventRegistry;
  let catalog: Awaited<ReturnType<typeof prepareCatalog>>;
  const teamTools = new Set<string>();
  const mountTools = new Set<string>();
  let mounts: MountRegistry = EMPTY_MOUNTS;
  try {
    await loadPlugins(profile, options.plugins);
    events = checkProfile(profile, options.plugins);
    catalog = await prepareCatalog(profile, options.subagents);
    const subagent = profile.tryGet('multiagent');
    if (subagent !== undefined) {
      // The kernel registers delegation tools itself and only these receive a SpawnHandle.
      for (const tool of requireContract('multiagent', subagent, MULTIAGENT_CONTRACTS, ['tools'], '').tools(catalog.view)) {
        profile.defer(profile.get('tools').register(tool));
        teamTools.add(tool.name);
      }
    }
    const kernelTools = [];
    const store = profile.tryGet('pluginStore');
    if (store !== undefined) requireContract('pluginStore', store, PLUGIN_STORE_CONTRACTS, ['list', 'get', 'save', 'read'], '');
    if ((options.mountable ?? []).length > 0) {
      const modelVisible = options.plugins.flatMap(({ plugin }) => (plugin.events ?? []).filter((spec) => spec.modelVisible).map((spec) => spec.name));
      mounts = await prepareMounts(profile, options.mountable ?? [], modelVisible);
    }
    // Saved plugins can be loaded only through a runner; without one the store is search and save only.
    const runner = profile.tryGet('pluginRunner');
    if (runner !== undefined) requireContract('pluginRunner', runner, PLUGIN_RUNNER_CONTRACTS, ['start'], '');
    if ((options.mountable ?? []).length > 0 || (store !== undefined && runner !== undefined)) kernelTools.push(...MOUNT_TOOLS);
    if (store !== undefined) kernelTools.push(...STORE_TOOLS);
    // Registered by the kernel, and only these receive a MountHandle.
    for (const tool of kernelTools) {
      profile.defer(profile.get('tools').register(tool));
      mountTools.add(tool.name);
    }
  } catch (error) {
    await root.dispose();
    throw error;
  }
  const sessions = new SessionManager(profile, { ...DEFAULT_SESSION_CONFIG, ...options.session }, events, teamTools, catalog, { registry: mounts, tools: mountTools }, options.now);
  return {
    root,
    profile,
    sessions,
    bus: new CommandBus(sessions, profile, events),
    events,
    async dispose() {
      await sessions.closeAll();
      await root.dispose();
    },
  };
};
