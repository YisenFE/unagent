import { HarnessError, type CommandDefinition, type CommandRegistry } from '@unagent/contracts';

/** `name`, or `package:name` for commands an installed package brings. */
const COMMAND_NAME = /^[a-z][a-z0-9-]{0,63}(?::[a-z0-9][a-z0-9-]{0,63})?$/;

/** Slash commands contributed by plugins. Names and aliases share one namespace. */
export const createCommandRegistry = (): CommandRegistry => {
  const byName = new Map<string, CommandDefinition>();
  const commands: CommandDefinition[] = [];
  return {
    register(command) {
      const names = [command.name, ...(command.aliases ?? [])];
      for (const name of names) {
        if (!COMMAND_NAME.test(name)) throw new HarnessError('config_invalid', `invalid command name "/${name}"`);
        if (byName.has(name)) throw new HarnessError('plugin_duplicate_service', `command "/${name}" is already registered`);
      }
      for (const name of names) byName.set(name, command);
      commands.push(command);
      return () => {
        for (const name of names) if (byName.get(name) === command) byName.delete(name);
        const index = commands.indexOf(command);
        if (index >= 0) commands.splice(index, 1);
      };
    },
    get: (name) => byName.get(name.toLowerCase()),
    list: () => [...commands].sort((a, b) => a.name.localeCompare(b.name)),
  };
};
