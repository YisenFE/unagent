import { definePlugin, type AgentCatalogView, type MultiagentProvider, type ToolDefinition } from '@unagent/contracts';
import { agentTools } from './agents.ts';
import { TEAM_TOOLS } from './team-tools.ts';

export { agentCatalogTool, agentCloseTool, agentListTool, agentSendTool, agentTools, createStartAgentTool, subagentTool } from './agents.ts';
export { TEAM_TOOLS } from './team-tools.ts';

/** Every tool this plugin gives a session for the given catalog. */
export const multiagentTools = (catalog: AgentCatalogView): ToolDefinition[] => [...agentTools(catalog), ...TEAM_TOOLS];

/** Catalog-dependent tools whose schema enumerates the concrete catalog. */
export const catalogTools = (catalog: AgentCatalogView): ToolDefinition[] => agentTools(catalog);

/** Catalog-independent team/task/channel tools. */
export const teamTools = (): ToolDefinition[] => [...TEAM_TOOLS];

export const defaultMultiagent: MultiagentProvider = {
  contract: 'multiagent@1',
  tools: multiagentTools,
  catalogTools,
  teamTools,
};

/** Subagents, collaborating agents, a shared task board and channels. */
export const multiagentDefault = definePlugin<undefined>({
  name: 'multiagent-default',
  provides: ['multiagent'],
  resolveConfig: () => undefined,
  apply(ctx) {
    ctx.provide('multiagent', defaultMultiagent);
  },
});
