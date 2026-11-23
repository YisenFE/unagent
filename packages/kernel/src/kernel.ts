import { SUBAGENT_CONTRACTS, type PluginEntry } from '@unagent/contracts';
import { requireContract } from './host/contracts.ts';
import { CommandBus } from './bus/command-bus.ts';
import { createCommandRegistry } from './commands/registry.ts';
import { loadPlugins } from './host/plugin-host.ts';
import { checkProfile, type PluginEventRegistry } from './host/profile-check.ts';
import { Scope } from './host/scope.ts';
import { SessionManager } from './session/manager.ts';
import { DEFAULT_SESSION_CONFIG, type SessionConfig } from './session/session.ts';
import { createToolRegistry } from './tools/registry.ts';

export interface KernelOptions {
  plugins: readonly PluginEntry[];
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
  const subagentTools = new Set<string>();
  try {
    await loadPlugins(profile, options.plugins);
    events = checkProfile(profile, options.plugins);
    const subagent = profile.tryGet('subagent');
    if (subagent !== undefined) {
      // The kernel registers delegation tools itself and only these receive a SpawnHandle.
      for (const tool of requireContract('subagent', subagent, SUBAGENT_CONTRACTS, ['tools'], '').tools()) {
        profile.defer(profile.get('tools').register(tool));
        subagentTools.add(tool.name);
      }
    }
  } catch (error) {
    await root.dispose();
    throw error;
  }
  const sessions = new SessionManager(profile, { ...DEFAULT_SESSION_CONFIG, ...options.session }, events, subagentTools, options.now);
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
