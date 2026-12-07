import type { SessionClient } from './session-client.ts';
import { executeSlashCommand, findCommand, parseSlashCommand, type CommandMenu, type CommandRunner } from './commands.ts';

export interface SubmitTextDeps {
  client: SessionClient;
  menu: CommandMenu;
  runner: CommandRunner;
  printError(message: string): void;
}

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** "/" plus a known command runs locally; everything else is sent as model prompt text. */
export const submitText = async (text: string, deps: SubmitTextDeps): Promise<void> => {
  const command = parseSlashCommand(text);
  // A leading "/word" is only a command when a command by that name exists.
  // Anything else (e.g. "/tmp is broken") is ordinary prompt text and goes to the model.
  if (command !== null && await isKnownCommand(command.name, deps)) {
    await executeSlashCommand(deps.runner, command, text);
    return;
  }
  try {
    await deps.client.submit(text);
  } catch (error) {
    deps.printError(`✗ ${errorText(error)}`);
  }
};

/**
 * "/" alone and a still-unknown list (daemon unreachable) go to the command
 * path, which knows best. The list arrives just after attach, so a command
 * typed in that window triggers a refresh before it is judged unknown.
 */
const isKnownCommand = async (name: string, deps: SubmitTextDeps): Promise<boolean> => {
  if (name === '') return true;
  if (deps.menu.commands.length === 0) await deps.client.refreshCommands().catch(() => undefined);
  return deps.menu.commands.length === 0 || findCommand(deps.menu.commands, name) !== undefined;
};
