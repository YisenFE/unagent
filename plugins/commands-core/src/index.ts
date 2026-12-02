import { definePlugin, type CommandDefinition } from '@unagent/contracts';
import { approvalCommand } from './approval.ts';
import { codeCommand } from './code.ts';
import { modelCommand } from './model.ts';
import { workflowCommand } from './workflow.ts';

export { approvalCommand } from './approval.ts';
export { codeCommand } from './code.ts';
export { modelCommand } from './model.ts';
export { workflowCommand } from './workflow.ts';

/** Closes the client that ran it. The daemon and the session keep running and can be resumed. */
export const exitCommand: CommandDefinition = {
  name: 'exit',
  aliases: ['quit'],
  description: 'Exit unAgent (the session keeps running)',
  selection: 'run',
  run: async () => ({ actions: [{ type: 'exit' }] }),
};

export const CORE_COMMANDS: readonly CommandDefinition[] = [exitCommand, approvalCommand, modelCommand, codeCommand, workflowCommand];

/** Built-in slash commands. Other plugins add theirs the same way, through the `commands` service. */
export const commandsCore = definePlugin<undefined>({
  name: 'commands-core',
  inject: ['commands'],
  resolveConfig: () => undefined,
  apply(ctx) {
    for (const command of CORE_COMMANDS) ctx.effect(() => ctx.get('commands').register(command));
  },
});
