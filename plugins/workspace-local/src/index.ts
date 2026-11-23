import { definePlugin } from '@unagent/contracts';
import { localWorkspaceProvider } from './local.ts';

export { isInside, resolveInside } from './boundary.ts';
export { localWorkspaceProvider } from './local.ts';
export { localShell } from './shell.ts';

/** File access confined to the session directory, and an unsandboxed shell in it. */
export const workspaceLocal = definePlugin<undefined>({
  name: 'workspace-local',
  provides: ['workspace'],
  resolveConfig: () => undefined,
  apply(ctx) {
    ctx.provide('workspace', localWorkspaceProvider);
  },
});
