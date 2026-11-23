import type { Disposer, SessionId } from './ids.ts';

/**
 * Something a command asks the client to do. Clients ignore action types they
 * do not know, so plugins can add new ones without breaking older clients.
 */
export type ClientAction =
  /** Close this client; the daemon and the session keep running. */
  | { type: 'exit' }
  /** Show a line of text in the client's transcript. */
  | { type: 'print'; text: string };

export interface CommandContext {
  sessionId: SessionId;
  /** Everything after the command name, trimmed; '' when none. */
  args: string;
}

export interface CommandResult {
  actions: ClientAction[];
}

/** A slash command contributed by a plugin, typed by the user as `/name args`. */
export interface CommandDefinition {
  /** Lowercase, starts with a letter: `exit`, `model-info`. */
  name: string;
  description: string;
  aliases?: string[];
  /** Shown after the name in menus, e.g. "<model>". */
  argumentHint?: string;
  run(ctx: CommandContext): Promise<CommandResult>;
}

/** What clients receive when they list commands. */
export interface CommandInfo {
  name: string;
  description: string;
  aliases: string[];
  argumentHint?: string;
}

export interface CommandRegistry {
  /** Rejects invalid names and any name or alias that is already taken. */
  register(command: CommandDefinition): Disposer;
  /** Looks up by name or alias. */
  get(name: string): CommandDefinition | undefined;
  list(): CommandDefinition[];
}
