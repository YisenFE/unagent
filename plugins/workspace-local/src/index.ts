import { configObject, definePlugin, HarnessError } from '@unagent/contracts';
import { createLocalWorkspace } from './local.ts';
import { DEFAULT_SANDBOX, type SandboxConfig } from './sandbox.ts';

export { isInside, resolveInside } from './boundary.ts';
export { createLocalWorkspace, localWorkspaceProvider } from './local.ts';
export { localShell } from './shell.ts';
export { DEFAULT_SANDBOX, bwrapArgs, defaultAllowRead, defaultDenyRead, launchFor, seatbeltProfile, type SandboxConfig } from './sandbox.ts';

/** Operator [sandbox] defaults for the OS shell isolation layer. */
export interface WorkspaceLocalConfig {
  mode: 'auto' | 'off';
  network: boolean;
  writable: string[];
}

/**
 * File access is confined to the session directory by the workspace provider;
 * the approval mode selects fullFs/sandbox-off per call. The config sets the
 * OS-sandbox implementation defaults (mode/network/extra writable dirs).
 */
export const workspaceLocal = definePlugin<WorkspaceLocalConfig>({
  name: 'workspace-local',
  provides: ['workspace'],
  resolveConfig(raw) {
    const config = configObject('workspace-local', raw);
    const mode = config.mode === undefined ? 'auto' : config.mode;
    if (mode !== 'auto' && mode !== 'off') {
      throw new HarnessError('config_invalid', 'workspace-local: "mode" must be one of auto, off');
    }
    const network = config.network === undefined ? false : config.network;
    if (typeof network !== 'boolean') {
      throw new HarnessError('config_invalid', 'workspace-local: "network" must be a boolean');
    }
    const writable = Array.isArray(config.writable)
      ? config.writable.filter((entry): entry is string => typeof entry === 'string')
      : [];
    return { mode, network, writable };
  },
  apply(ctx, config) {
    const sandbox: SandboxConfig = {
      ...DEFAULT_SANDBOX,
      mode: config.mode,
      network: config.network,
      writable: config.writable,
    };
    ctx.provide('workspace', createLocalWorkspace(sandbox));
  },
});
