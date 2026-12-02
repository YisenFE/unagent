import type { ClientAction, CommandInfo, CommandResult, MenuView } from '@unagent/contracts';
import { confirmedTokenMatches } from './command-chip.ts';
import type { MenuAction } from './input.ts';

export interface SlashCommand {
  name: string;
  args: string;
}

/**
 * `/name args` typed on one line. Text like "/usr/bin/env ..." is not a
 * command (a slash follows the name), so paths still go to the model.
 */
export const parseSlashCommand = (text: string): SlashCommand | null => {
  if (text === '/') return { name: '', args: '' };
  const match = /^\/([A-Za-z][\w-]*(?::[\w-]+)?)(?:\s+([\s\S]*))?$/.exec(text);
  if (match === null) return null;
  return { name: (match[1] ?? '').toLowerCase(), args: (match[2] ?? '').trim() };
};

export const findCommand = (commands: readonly CommandInfo[], name: string): CommandInfo | undefined =>
  commands.find((command) => command.name === name || command.aliases.includes(name));

/** Prefix the menu filters by: what follows "/" while no space has been typed yet; null when the menu is closed. */
export const menuPrefix = (text: string): string | null => {
  const match = /^\/([A-Za-z0-9:-]*)$/.exec(text);
  return match === null ? null : (match[1] ?? '').toLowerCase();
};

/** The part after `package:`, so `/today` finds `notes:today`. */
const shortName = (name: string): string => name.slice(name.indexOf(':') + 1);

/** Commands whose name, alias or package command name starts with `prefix`; full-name matches first. */
export const matchCommands = (commands: readonly CommandInfo[], prefix: string): CommandInfo[] => {
  const byName = commands.filter((command) => command.name.startsWith(prefix));
  const byShort = commands.filter((command) => !byName.includes(command) && command.name.includes(':') && shortName(command.name).startsWith(prefix));
  const byAlias = commands.filter((command) => !byName.includes(command) && !byShort.includes(command) && command.aliases.some((alias) => alias.startsWith(prefix)));
  return [...byName, ...byShort, ...byAlias];
};

/** What the app does after a menu key. */
export type MenuOutcome = { type: 'redraw' } | { type: 'complete'; text: string; name: string } | { type: 'run'; name: string };

/**
 * Slash-command menu state: the known commands, the selected row, and whether
 * Esc closed the menu for the text currently typed.
 */
export class CommandMenu {
  commands: CommandInfo[] = [];
  /** Command confirmed from the menu; the input chips it until the leading token changes. */
  confirmed: string | undefined;
  private selected = 0;
  private dismissedFor: string | null = null;

  /** Typing resets the selection, reopens a menu that Esc closed, and cancels a stale chip. */
  textChanged(text: string): void {
    this.selected = 0;
    if (this.dismissedFor !== text) this.dismissedFor = null;
    if (this.confirmed !== undefined && !confirmedTokenMatches(text, this.confirmed)) this.confirmed = undefined;
  }

  /** Matching commands, or null when the menu is closed (including before the first command list arrives). */
  items(text: string, blocked: boolean): CommandInfo[] | null {
    if (blocked || this.commands.length === 0 || this.dismissedFor === text) return null;
    const prefix = menuPrefix(text);
    return prefix === null ? null : matchCommands(this.commands, prefix);
  }

  /**
   * True only while at least one command matches. With no match the list still
   * renders its "no matching command" hint, but Enter must fall through to
   * submit: a leading "/word" can be ordinary prompt text.
   */
  open(text: string, blocked: boolean): boolean {
    const items = this.items(text, blocked);
    return items !== null && items.length > 0;
  }

  view(text: string, blocked: boolean): { items: CommandInfo[]; selected: number } | null {
    const items = this.items(text, blocked);
    return items === null ? null : { items, selected: Math.min(this.selected, Math.max(0, items.length - 1)) };
  }

  act(action: MenuAction, text: string, items: CommandInfo[]): MenuOutcome {
    if (action === 'close') {
      this.dismissedFor = text;
      return { type: 'redraw' };
    }
    if (action === 'up' || action === 'down') {
      const count = Math.max(1, items.length);
      this.selected = (this.selected + (action === 'up' ? -1 : 1) + count) % count;
      return { type: 'redraw' };
    }
    const chosen = items[Math.min(this.selected, items.length - 1)];
    // With no matching item there is nothing to select; keep typing (Esc closes the list, then Enter sends).
    if (chosen === undefined) return { type: 'redraw' };
    // Selecting a prompt command fills the input; selecting a setting/action runs it at once.
    if (chosen.selection === 'insert') return { type: 'complete', text: `/${chosen.name} `, name: chosen.name };
    return { type: 'run', name: chosen.name };
  }
}

export interface CommandRunner {
  commands: () => readonly CommandInfo[];
  run: (name: string, args: string) => Promise<CommandResult>;
  /** Commits a line to the transcript; text is already sanitized by the caller where needed. */
  print: (line: string) => void;
  exit: () => void;
  echo: (typed: string) => string;
  error: (message: string) => string;
  sanitize: (text: string) => string;
  /** Opens or replaces the interactive list a command returned. */
  menu: (view: MenuView) => void;
  /** Opens a URL in the user's browser; a client that cannot prints it instead. */
  openUrl?: (url: string) => void;
  /** Fetches the command list again; a command may have added some (an install). */
  refreshCommands?: () => Promise<void>;
}

/** Carries out one action. Unknown types come from newer plugins and are skipped, not treated as errors. */
export const performAction = (runner: CommandRunner, action: ClientAction | { type: string }): void => {
  if (action.type === 'exit') runner.exit();
  else if (action.type === 'print' && 'text' in action && typeof action.text === 'string') runner.print(runner.sanitize(action.text));
  else if (action.type === 'menu' && 'menu' in action && typeof action.menu === 'object' && action.menu !== null) runner.menu(action.menu as MenuView);
  else if (action.type === 'open-url' && 'url' in action && typeof action.url === 'string') {
    if (runner.openUrl === undefined) runner.print(runner.sanitize(action.url));
    else runner.openUrl(action.url);
  }
};

/** Echoes the typed command, rejects unknown names locally, runs it on the daemon and performs the returned actions. */
export const executeSlashCommand = async (runner: CommandRunner, command: SlashCommand, typed: string): Promise<void> => {
  runner.print(runner.echo(typed));
  const known = runner.commands();
  // Before the first command list arrives there is nothing to check against, so the daemon decides.
  if (command.name === '' || (known.length > 0 && findCommand(known, command.name) === undefined)) {
    const list = known.map((entry) => `/${entry.name}`).join(', ');
    runner.print(runner.error(`unknown command ${runner.sanitize(typed)}${list === '' ? '' : `; available: ${list}`}`));
    return;
  }
  try {
    const result = await runner.run(command.name, command.args);
    for (const action of result.actions) performAction(runner, action);
    await runner.refreshCommands?.().catch(() => undefined);
  } catch (error) {
    runner.print(runner.error(`/${command.name}: ${runner.sanitize(error instanceof Error ? error.message : String(error))}`));
  }
};
