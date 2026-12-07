import type { CommandContext, CommandResult, ModelProvider, SessionStore } from '@unagent/contracts';
import type { MemoryLocalConfig } from './config.ts';
import type { MemoryLocalStore } from './memory-local-store.ts';
import type { ParsedMemoryArgs } from './command-support.ts';

export interface MemoryCommandDeps {
  store: MemoryLocalStore;
  config: MemoryLocalConfig;
  sessionStore: SessionStore;
  getModel?: () => ModelProvider | undefined;
}

export type MemoryAction = (parsed: ParsedMemoryArgs, ctx: CommandContext) => Promise<CommandResult>;
