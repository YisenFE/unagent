import { HarnessError, configObject, definePlugin } from '@unagent/contracts';
import { createLocalWorkspace } from './local.ts';
import { DEFAULT_SANDBOX, type SandboxConfig } from './sandbox.ts';

export { isInside, resolveInside } from './boundary.ts';
export { createLocalWorkspace, localWorkspaceProvider } from './local.ts';
export { localShell } from './shell.ts';
export { DEFAULT_SANDBOX, bwrapArgs, defaultDenyRead, launchFor, seatbeltProfile, type SandboxConfig } from './sandbox.ts';

const PLUGIN = 'workspace-local';

const paths = (config: Record<string, unknown>, key: string, fallback: string[]): string[] => {
  const value = config[key] ?? fallback;
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || !item.startsWith('/'))) {
    throw new HarnessError('config_invalid', `${PLUGIN}: "sandbox.${key}" must be a list of absolute paths`);
  }
  return value as string[];
};

export const resolveSandboxConfig = (raw: unknown): SandboxConfig => {
  if (raw === undefined) return DEFAULT_SANDBOX;
  const config = configObject(`${PLUGIN} sandbox`, raw);
  const mode = config.mode ?? 'auto';
  if (mode !== 'auto' && mode !== 'off') throw new HarnessError('config_invalid', `${PLUGIN}: "sandbox.mode" must be "auto" or "off"`);
  if (config.network !== undefined && typeof config.network !== 'boolean') throw new HarnessError('config_invalid', `${PLUGIN}: "sandbox.network" must be true or false`);
  // Extra denyRead entries add to the defaults; credentials and unAgent's settings stay hidden.
  return { mode, network: config.network === true, writable: paths(config, 'writable', []), denyRead: [...DEFAULT_SANDBOX.denyRead, ...paths(config, 'denyRead', [])] };
};

/** File access confined to the session directory, and a shell sandboxed by the OS (see sandbox.ts). */
export const workspaceLocal = definePlugin<SandboxConfig>({
  name: PLUGIN,
  provides: ['workspace'],
  resolveConfig: (raw) => resolveSandboxConfig(raw === undefined ? undefined : (configObject(PLUGIN, raw).sandbox)),
  apply(ctx, config) {
    ctx.provide('workspace', createLocalWorkspace(config));
  },
});
