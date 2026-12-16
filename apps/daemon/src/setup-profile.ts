import { join } from 'node:path';
import type { PluginEntry } from '@unagent/contracts';
import { contextDefault } from '@unagent/plugin-context-default';
import { loopDefault } from '@unagent/plugin-loop-default';
import { storeJsonl } from '@unagent/plugin-store-jsonl';
import { workspaceLocal } from '@unagent/plugin-workspace-local';
import { setupModelPlugin } from './setup-model.ts';

/**
 * Minimal profile for setup mode. The RPC gate rejects ordinary session methods,
 * but createKernel's profile check still requires store/loop/context/workspace
 * and a model service. No tools, prompts, approvals, MCP or model provider are
 * loaded here.
 */
export const setupProfile = (dataDir: string): readonly PluginEntry[] => [
  { plugin: storeJsonl, config: { dir: join(dataDir, 'sessions') } },
  { plugin: loopDefault },
  { plugin: contextDefault },
  { plugin: workspaceLocal },
  { plugin: setupModelPlugin },
];
