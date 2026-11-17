import type { PluginEntry } from '@unagent/contracts';
import { loadPlugins } from './host/plugin-host.ts';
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
  dispose(): Promise<void>;
}

/** root (kernel services) -> profile (plugins) -> session (per-session overrides). */
export const createKernel = async (options: KernelOptions): Promise<Kernel> => {
  const root = new Scope('root');
  root.defer(root.provide('tools', createToolRegistry()));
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
    async dispose() {
      await sessions.closeAll();
      await root.dispose();
    },
  };
};
