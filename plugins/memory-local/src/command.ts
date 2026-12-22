import type { CommandDefinition, CommandResult } from '@unagent/contracts';
import { basicActions } from './command-basic.ts';
import { pipelineActions } from './command-pipeline.ts';
import { parseMemoryArgs, print, USAGE } from './command-support.ts';
import type { MemoryCommandDeps } from './command-types.ts';

export const createMemoryCommand = (deps: MemoryCommandDeps): CommandDefinition => {
  const actions: Record<string, ReturnType<typeof basicActions>[string] | undefined> = {
    ...basicActions(deps),
    ...pipelineActions(deps),
  };
  return {
    name: 'memory',
    aliases: ['mem'],
    description: 'Manage local persistent memories, proposals, extraction and consolidation',
    argumentHint: '<status|list|search|add|show|forget|mode|inbox|extract|consolidate|jobs|reset>',
    selection: 'run',
    async run(ctx): Promise<CommandResult> {
      const parsed = parseMemoryArgs(ctx.args);
      const key = parsed.subcommand === 'save' ? 'add' : parsed.subcommand;
      const action = key === '' ? actions[''] : actions[key];
      if (!action) return print(`unknown /memory subcommand: ${parsed.subcommand}\n${USAGE}`);
      try {
        const result = await action(parsed, ctx);
        if (key === 'add' || key === 'approve') deps.onAdded?.(ctx.sessionId);
        return result;
      } catch (error) {
        return print(`memory: ${error instanceof Error ? error.message : String(error)}\n${USAGE}`);
      }
    },
  };
};
