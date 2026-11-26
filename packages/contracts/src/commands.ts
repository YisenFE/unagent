import type { SessionApprovalPolicy } from './approval.ts';
import type { Disposer, JsonValue, SessionId } from './ids.ts';

/**
 * Something a command asks the client to do. Clients ignore action types they
 * do not know, so plugins can add new ones without breaking older clients.
 */
export type ClientAction =
  /** Close this client; the daemon and the session keep running. */
  | { type: 'exit' }
  /** Show a line of text in the client's transcript. */
  | { type: 'print'; text: string };

/**
 * What a command may do to its session. Every change goes through the kernel,
 * which logs it as an event; the handle stops working when the command returns.
 */
export interface SessionHandle {
  readonly sessionId: SessionId;
  /** Aborted when the command's handle is revoked. */
  readonly signal: AbortSignal;
  /** The session's current approval override, or null when the profile policy applies unchanged. */
  approvalPolicy(): SessionApprovalPolicy | null;
  /** Sets or (with null) resets the override. Needs the session.approve grant. */
  setApprovalPolicy(policy: SessionApprovalPolicy | null): Promise<void>;
  /** Whether workflow mode is on for this session. */
  workflowMode(): boolean;
  /** Turns workflow mode on or off; logged, replayed on resume, copied to agents started afterwards. */
  setWorkflowMode(on: boolean): Promise<void>;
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
