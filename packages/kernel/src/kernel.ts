import type { PluginEntry } from '@unagent/contracts';
import { CommandBus } from './bus/command-bus.ts';
import { createCommandRegistry } from './commands/registry.ts';
import { loadPlugins } from './host/plugin-host.ts';
import { Scope } from './host/scope.ts';
import { SessionManager } from './session/manager.ts';
import { DEFAULT_SESSION_CONFIG, type SessionConfig } from './session/session.ts';
import { defaultPromptBuilder } from './prompt.ts';
import { createToolRegistry } from './tools/registry.ts';
import { localWorkspaceProvider } from './workspace/local.ts';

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
  dispose(): Promise<void>;
}

/**
 * root (kernel services and replaceable defaults) -> profile (plugins) -> session.
 * A profile plugin providing `workspace` or `prompt` shadows the root default.
 */
export const createKernel = async (options: KernelOptions): Promise<Kernel> => {
  const root = new Scope('root');
  root.defer(root.provide('tools', createToolRegistry()));
  root.defer(root.provide('commands', createCommandRegistry()));
  root.defer(root.provide('workspace', localWorkspaceProvider));
  root.defer(root.provide('prompt', defaultPromptBuilder));
  const profile = root.fork('profile');
  try {
    await loadPlugins(profile, options.plugins);
  } catch (error) {
    await root.dispose();
    throw error;
  }
  const sessions = new SessionManager(profile, { ...DEFAULT_SESSION_CONFIG, ...options.session }, options.now);
  return {
    root,
    profile,
    sessions,
    bus: new CommandBus(sessions, profile),
    async dispose() {
      await sessions.closeAll();
      await root.dispose();
    },
  };
};
