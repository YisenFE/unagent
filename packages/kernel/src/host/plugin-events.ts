import { HarnessError, type JsonValue, type SessionEvent, type SessionId } from '@unagent/contracts';
import type { EventLog } from '../log/event-log.ts';
import type { PluginEventRegistry } from './profile-check.ts';
import type { Scope } from './scope.ts';

/**
 * Appends a plugin event after checking that `plugin` declared `name` and
 * that the payload matches the declared schema. The envelope carries both
 * flags so readers without the plugin can still decide what to do.
 */
export const appendPluginEvent = async (
  log: EventLog,
  scope: Scope,
  registry: PluginEventRegistry,
  plugin: string,
  name: string,
  payload: JsonValue,
): Promise<void> => {
  const registered = registry.get(name);
  if (registered === undefined || registered.plugin !== plugin) {
    throw new HarnessError('contract_violation', `plugin ${plugin} did not declare event "${name}"`);
  }
  const invalid = scope.get('validator').validate(registered.spec.schema, payload);
  if (invalid !== null) throw new HarnessError('contract_violation', `event "${name}" does not match its schema: ${invalid}`);
  await log.append({ type: 'plugin/event', plugin, name, payload, modelVisible: registered.spec.modelVisible, ignorable: registered.spec.ignorable });
};

/** A stored log may only contain plugin events this profile knows, or ones marked ignorable. */
export const checkLoggedPluginEvents = (sessionId: SessionId, events: readonly SessionEvent[], registry: PluginEventRegistry): void => {
  for (const event of events) {
    if (event.type === 'plugin/event' && !event.ignorable && registry.get(event.name) === undefined) {
      throw new HarnessError(
        'log_version_unsupported',
        `session ${sessionId} has event "${event.name}" from plugin ${event.plugin}, which is not loaded and not marked ignorable; add that plugin to the profile`,
      );
    }
  }
};

/** Runs each plugin's recovery hook after the kernel's own recovery; a hook can append only its own events. */
export const runPluginRecovery = async (log: EventLog, scope: Scope, registry: PluginEventRegistry, sessionId: SessionId): Promise<void> => {
  for (const { plugin, hook } of registry.recoveryHooks) {
    await hook({ sessionId, events: log.events, append: (name, payload) => appendPluginEvent(log, scope, registry, plugin, name, payload) });
  }
};
