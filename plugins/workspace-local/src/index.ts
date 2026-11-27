import { definePlugin } from '@unagent/contracts';
import { localWorkspaceProvider } from './local.ts';

export { isInside, resolveInside } from './boundary.ts';
export { createLocalWorkspace, localWorkspaceProvider } from './local.ts';
export { localShell } from './shell.ts';
export { DEFAULT_SANDBOX, bwrapArgs, defaultAllowRead, defaultDenyRead, launchFor, seatbeltProfile, type SandboxConfig } from './sandbox.ts';

/**
 * File access confined to the session directory, and a shell sandboxed by the
 * OS. There are no sandbox settings: the approval mode decides, and allow-all
 * (full access) runs commands unsandboxed.
 */
export const workspaceLocal = definePlugin<undefined>({
  name: 'workspace-local',
  provides: ['workspace'],
  resolveConfig: () => undefined,
  apply(ctx) {
    ctx.provide('workspace', localWorkspaceProvider);
  },
});
