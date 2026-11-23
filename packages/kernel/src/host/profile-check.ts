import {
  AGENT_LOOP_CONTRACTS,
  CONTEXT_CONTRACTS,
  HarnessError,
  PROMPT_CONTRACTS,
  RESERVED_EVENT_PREFIXES,
  WORKSPACE_CONTRACTS,
  type PluginEntry,
  type PluginEventSpec,
  type PluginRecoveryHook,
} from '@unagent/contracts';
import { requireContract } from './contracts.ts';
import type { Scope } from './scope.ts';

const EVENT_NAME = /^([a-z][a-z0-9-]*)\/([a-z][a-z0-9-]*)$/;

export interface RegisteredEvent {
  plugin: string;
  spec: PluginEventSpec;
}

/** Plugin events and recovery hooks of a loaded profile. */
export interface PluginEventRegistry {
  get(name: string): RegisteredEvent | undefined;
  recoveryHooks: readonly { plugin: string; hook: PluginRecoveryHook }[];
}

const invalid = (message: string): HarnessError => new HarnessError('config_invalid', message);

const checkSpec = (plugin: string, spec: PluginEventSpec, seen: Map<string, RegisteredEvent>): void => {
  const match = EVENT_NAME.exec(spec.name);
  if (match === null) throw invalid(`plugin ${plugin} declares event "${spec.name}"; names are "<plugin>/<event>" in lowercase`);
  const prefix = match[1] ?? '';
  if ((RESERVED_EVENT_PREFIXES as readonly string[]).includes(prefix)) throw invalid(`plugin ${plugin} declares event "${spec.name}" with the reserved prefix "${prefix}/"`);
  if (prefix !== plugin) throw invalid(`plugin ${plugin} declares event "${spec.name}"; its events must start with "${plugin}/"`);
  if (typeof spec.schema !== 'object' || spec.schema === null || typeof spec.modelVisible !== 'boolean' || typeof spec.ignorable !== 'boolean') {
    throw invalid(`plugin ${plugin} declares event "${spec.name}" without a schema, modelVisible and ignorable`);
  }
  const other = seen.get(spec.name);
  if (other !== undefined) throw invalid(`event "${spec.name}" is declared by both ${other.plugin} and ${plugin}`);
  seen.set(spec.name, { plugin, spec });
};

/** Every capability a session needs must be present and implement a supported contract version. */
const checkCapabilities = (profile: Scope): void => {
  requireContract('agentLoop', profile.tryGet('agentLoop'), AGENT_LOOP_CONTRACTS, ['runTurn'], 'add loop-default to the profile');
  requireContract('context', profile.tryGet('context'), CONTEXT_CONTRACTS, ['project'], 'add context-default to the profile');
  requireContract('workspace', profile.tryGet('workspace'), WORKSPACE_CONTRACTS, ['open'], 'add workspace-local to the profile');
  const prompt = profile.tryGet('prompt');
  if (prompt !== undefined) requireContract('prompt', prompt, PROMPT_CONTRACTS, ['build'], '');
  for (const key of ['model', 'store'] as const) {
    if (profile.tryGet(key) === undefined) throw new HarnessError('plugin_missing_dependency', `no plugin provides "${key}"`);
  }
};

/**
 * Checks a loaded profile before any session starts: required capabilities
 * and their contract versions, plugin event names and flags, and that the
 * context plugin projects every model-visible plugin event.
 */
export const checkProfile = (profile: Scope, entries: readonly PluginEntry[]): PluginEventRegistry => {
  checkCapabilities(profile);
  const events = new Map<string, RegisteredEvent>();
  const recoveryHooks: { plugin: string; hook: PluginRecoveryHook }[] = [];
  for (const { plugin } of entries) {
    for (const spec of plugin.events ?? []) checkSpec(plugin.name, spec, events);
    if (plugin.recover !== undefined) recoveryHooks.push({ plugin: plugin.name, hook: plugin.recover });
  }
  const projected = new Set(profile.tryGet('context')?.projects ?? []);
  for (const { plugin, spec } of events.values()) {
    if (spec.modelVisible && !projected.has(spec.name)) {
      throw invalid(`event "${spec.name}" of ${plugin} is model-visible, but the context plugin does not project it`);
    }
  }
  if (events.size > 0 && profile.tryGet('validator') === undefined) {
    throw new HarnessError('plugin_missing_dependency', 'plugin events need a schema validator; add validator-ajv to the profile');
  }
  return { get: (name) => events.get(name), recoveryHooks };
};
