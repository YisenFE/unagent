import { definePlugin, deriveMessages, type ContextProvider } from '@unagent/contracts';

// Re-exported so existing `@unagent/plugin-context-default` imports keep working;
// the implementation lives in contracts because other context plugins may not
// depend on this package (scripts/check-deps.ts forbids plugin-to-plugin deps).
export { deriveMessages, renderToolResult } from '@unagent/contracts';

export const defaultContext: ContextProvider = { contract: 'context@1', project: deriveMessages };

export const contextDefault = definePlugin<undefined>({
  name: 'context-default',
  provides: ['context'],
  resolveConfig: () => undefined,
  apply(ctx) {
    ctx.provide('context', defaultContext);
  },
});
