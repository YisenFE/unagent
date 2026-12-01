import type { SessionApprovalPolicy } from './approval.ts';
import type { ModelChoice } from './model-directory.ts';
import type { InputMode, SessionEvent } from './events.ts';
import type { Disposer, JsonValue, SessionId } from './ids.ts';

/**
 * Something a command asks the client to do. Clients ignore action types they
 * do not know, so plugins can add new ones without breaking older clients.
 */
export type ClientAction =
  /** Close this client; the daemon and the session keep running. */
  | { type: 'exit' }
  /** Show a line of text in the client's transcript. */
  | { type: 'print'; text: string }
  /** Open (or replace) an interactive list; see MenuView. Clients without it may print the items instead. */
  | { type: 'menu'; menu: MenuView }
  /** Open a URL in the user's browser, e.g. an OAuth login; a client that cannot should print it. */
  | { type: 'open-url'; url: string };

/**
 * A list a client shows and the user navigates. Choosing an item runs its
 * `command` (a slash command line without the slash, e.g. "plugin install x@y"),
 * whose result usually opens the next menu. The client knows nothing about
 * what the items are; the command that returned the menu does.
 */
export interface MenuView {
  title: string;
  /** Switching tab runs the tab's command. */
  tabs?: { label: string; command: string; active: boolean }[];
  /** Text above the items, wrapped to the width, e.g. a package's details. */
  lines?: string[];
  items: MenuItem[];
  /** Shown when there are no items. */
  empty?: string;
  /** Run on Left or Backspace with an empty filter; Esc closes the menu. */
  back?: string;
}

export interface MenuItem {
  label: string;
  /** Dimmed text after the label, cut at the width, e.g. a category. */
  detail?: string;
  /** Shown in full, wrapped, under the list while this item is selected, e.g. what a package does. */
  preview?: string[];
  /** Omitted for an item that only shows information. */
  command?: string;
}

/**
 * What a command may do to its session. Every change goes through the kernel,
 * which logs it as an event; the handle stops working when the command returns.
 */
export interface SessionHandle {
  readonly sessionId: SessionId;
  /** Aborted when the command's handle is revoked. */
  readonly signal: AbortSignal;
  /**
   * The session's committed log events, read through the kernel. Commands that
   * derive state to log their own event (e.g. /compact) use this instead of the
   * store, whose on-disk log may not yet contain non-durable trailing events.
   */
  events(): readonly SessionEvent[];
  /** The session's current approval override, or null when the profile policy applies unchanged. */
  approvalPolicy(): SessionApprovalPolicy | null;
  /** Sets or (with null) resets the override. Needs the session.approve grant. */
  setApprovalPolicy(policy: SessionApprovalPolicy | null): Promise<void>;
  /** The models this session may switch to, as `/model` lists them. */
  models(): readonly ModelChoice[];
  /** The name of the model this session runs now: the one it switched to, or the profile's. */
  model(): string;
  /**
   * Switches the model, logging `model/changed`; during a turn it waits for the
   * next boundary so one message never mixes two providers. Needs the
   * session.command grant. Throws `model_unknown` for a name it does not have.
   */
  setModel(name: string): Promise<'now' | 'next-turn'>;
  /**
   * Submits `text` as the user's input, as if typed, with an optional mode for the turn that takes it.
   * Needs the session.command grant. Used by commands such as /workflow <prompt>.
   */
  submit(text: string, mode?: InputMode): Promise<void>;
  /** Appends an event the command's plugin declared in its `events`. */
  appendEvent(name: string, payload: JsonValue): Promise<void>;
}

export interface CommandContext {
  sessionId: SessionId;
  /** Everything after the command name, trimmed; '' when none. */
  args: string;
  session: SessionHandle;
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
  /** Name of the plugin that registered the command; set by the kernel, any value a plugin sets is replaced. */
  owner?: string;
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
