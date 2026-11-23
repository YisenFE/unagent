import { definePlugin, type CommandDefinition } from '@unagent/contracts';

/** Closes the client that ran it. The daemon and the session keep running and can be resumed. */
export const exitCommand: CommandDefinition = {
  name: 'exit',
  aliases: ['quit'],
  description: 'Exit unAgent (the session keeps running)',
  run: async () => ({ actions: [{ type: 'exit' }] }),
};

export const CORE_COMMANDS: readonly CommandDefinition[] = [exitCommand];

/** Built-in slash commands. Other plugins add theirs the same way, through the `commands` service. */
export const commandsCore = definePlugin<undefined>({
  name: 'commands-core',
  inject: ['commands'],
  resolveConfig: () => undefined,
  apply(ctx) {
    for (const command of CORE_COMMANDS) ctx.effect(() => ctx.get('commands').register(command));
  },
});
