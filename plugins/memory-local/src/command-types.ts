import type { CommandContext, CommandResult, ModelProvider, SessionStore } from '@unagent/contracts';
import type { MemoryLocalConfig } from './config.ts';
import type { MemoryLocalStore } from './memory-local-store.ts';
import type { ParsedMemoryArgs } from './command-support.ts';

export interface MemoryCommandDeps {
  store: MemoryLocalStore;
  config: MemoryLocalConfig;
  sessionStore: SessionStore;
  getModel?: () => ModelProvider | undefined;
  /** The user added a memory from this session and expects it in the prompt right away. */
  onAdded?: (sessionId: string) => void;
}

export type MemoryAction = (parsed: ParsedMemoryArgs, ctx: CommandContext) => Promise<CommandResult>;
