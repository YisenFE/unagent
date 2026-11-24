import type { SessionEvent } from './events.ts';
import type { JsonSchema, JsonValue, SessionId } from './ids.ts';

/** Event name prefixes the kernel owns; a plugin event may not start with one. */
export const RESERVED_EVENT_PREFIXES = ['session', 'input', 'turn', 'step', 'model', 'tool', 'approval', 'log', 'plugin', 'team', 'mount'] as const;

/**
 * A session event a plugin defines. It is stored as a `plugin/event` envelope
 * carrying its name and both flags, so a reader that does not know the plugin
 * can still decide whether to skip the event.
 */
export interface PluginEventSpec {
  /** `<plugin name>/<event>`, lowercase, e.g. `compaction/applied`. */
  name: string;
  /** Validated against the payload when the event is appended. */
  schema: JsonSchema;
  /** If true, the context plugin must declare that it projects this event into model history. */
  modelVisible: boolean;
  /** If true, a reader that does not know the event skips it; otherwise it refuses to open the log. */
  ignorable: boolean;
}

export interface PluginRecoveryInput {
  sessionId: SessionId;
  /** The log after the kernel's own recovery. */
  events: readonly SessionEvent[];
  /** Appends one of this plugin's own events; other names are rejected. */
  append(name: string, payload: JsonValue): Promise<void>;
}

/** Runs after the kernel recovered a session, for plugins whose events have an in-progress state. */
export type PluginRecoveryHook = (input: PluginRecoveryInput) => Promise<void>;
