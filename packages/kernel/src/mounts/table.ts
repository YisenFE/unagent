import {
  HarnessError,
  type CommandRegistry,
  type Disposer,
  type MountableInfo,
  type MountHandle,
  type MountSlot,
  type MountView,
  type PluginSourceSpec,
  type PluginStore,
  type StoredPluginInfo,
  type StoredPluginKind,
  type SessionEvent,
  type ToolDefinition,
  type ToolRegistry,
} from '@unagent/contracts';
import { loadPlugins } from '../host/plugin-host.ts';
import type { Scope } from '../host/scope.ts';
import type { EventLog } from '../log/event-log.ts';
import { createToolRegistry } from '../tools/registry.ts';
import type { MountRegistry, PreparedMount } from './registry.ts';
import { findStored, preparedStored, type StoredPin } from './stored.ts';

type ServiceSlot = Exclude<MountSlot, 'tools'>;

interface Mounted {
  prepared: PreparedMount;
  scope: Scope;
  tools: ToolRegistry;
  /** Undoes what activation added to the session scope (the service, the hooks). */
  release: Disposer[];
}

const violation = (message: string): HarnessError => new HarnessError('contract_violation', message);

/** Plugins loaded at runtime may not add slash commands: those are shared by every session. */
export const NO_COMMANDS: CommandRegistry = {
  register: () => {
    throw violation('a plugin loaded at runtime cannot add slash commands');
  },
  get: () => undefined,
  list: () => [],
};

/** A loaded plugin by name; a saved one also by the version and hash that were approved. */
export interface MountRef {
  name: string;
  stored?: StoredPin;
}

const refOf = (event: Extract<SessionEvent, { type: 'mount/loaded' }>): MountRef =>
  event.version === undefined || event.sha256 === undefined ? { name: event.name } : { name: event.name, stored: { version: event.version, sha256: event.sha256 } };

/**
 * What a log leaves loaded, per slot, in load order. A later load in a loop
 * or context slot replaces the earlier one; an unload clears it.
 */
export const mountedRefs = (events: readonly SessionEvent[]): MountRef[] => {
  const tools: MountRef[] = [];
  const slots = new Map<ServiceSlot, MountRef>();
  for (const event of events) {
    if (event.type === 'mount/loaded') {
      if (event.slot === 'tools') tools.push(refOf(event));
      else slots.set(event.slot, refOf(event));
    } else if (event.type === 'mount/unloaded') {
      const index = tools.findIndex((ref) => ref.name === event.name);
      if (index >= 0) tools.splice(index, 1);
      if (event.slot !== 'tools' && slots.get(event.slot)?.name === event.name) slots.delete(event.slot);
    }
  }
  return [...tools, ...slots.values()];
};

export const mountedNames = (events: readonly SessionEvent[]): string[] => mountedRefs(events).map((ref) => ref.name);

/**
 * One agent's runtime plugins. Tools plugins take effect at once and are
 * called through plugin_call; a loop or context waits for the running turn
 * to end (`applyPending`). Every change is logged before it takes effect, so
 * resume rebuilds the same set.
 */
export class MountTable {
  private readonly session: Scope;
  private readonly registry: MountRegistry;
  private readonly log: EventLog;
  private readonly tools = new Map<string, Mounted>();
  private readonly current = new Map<ServiceSlot, Mounted>();
  /** What a slot holds after the turn; `null` falls back to the profile. Absent: no change. */
  private readonly target = new Map<ServiceSlot, Mounted | null>();

  /** Where model-written plugins are saved, and who saves them from this agent; absent without a pluginStore. */
  private readonly store: { store: PluginStore; createdBy: StoredPluginInfo['createdBy'] } | undefined;

  constructor(session: Scope, registry: MountRegistry, log: EventLog, store?: { store: PluginStore; createdBy: StoredPluginInfo['createdBy'] }) {
    this.session = session;
    this.registry = registry;
    this.log = log;
    this.store = store;
  }

  async search(query = '', kind?: StoredPluginKind): Promise<StoredPluginInfo[]> {
    const words = query.toLowerCase().split(/\s+/).filter((word) => word !== '');
    return (await this.requireStore().store.list()).filter((info) => {
      const text = `${info.name} ${info.description} ${info.whenToUse}`.toLowerCase();
      return (kind === undefined || info.kind === kind) && words.every((word) => text.includes(word));
    });
  }

  save(spec: PluginSourceSpec): Promise<StoredPluginInfo> {
    const { store, createdBy } = this.requireStore();
    if (this.registry.get(spec.name) !== undefined) throw violation(`"${spec.name}" is the name of a registered plugin; pick another name`);
    return store.save(spec, createdBy);
  }

  /**
   * The saved version plugin_load would load, for the approval request: a
   * registered name wins, so it returns undefined then (or without a store).
   */
  async resolveSaved(name: string, version?: number): Promise<{ info: StoredPluginInfo; source: string } | undefined> {
    if (this.registry.get(name) !== undefined || this.store === undefined) return undefined;
    const info = await findStored(this.store.store, name, version === undefined ? undefined : { version });
    return { info, source: await this.store.store.read(info) };
  }

  private requireStore(): NonNullable<MountTable['store']> {
    if (this.store === undefined) throw violation('no plugin store is configured');
    return this.store;
  }

  /** Registered plugins as an agent sees them. */
  registered(): MountableInfo[] {
    const loaded = new Set(this.names());
    return this.registry.list().map((entry) => ({ name: entry.name, slot: entry.slot, description: entry.description, tools: entry.tools, loaded: loaded.has(entry.name) }));
  }

  /** What this agent has loaded, including loop or context changes that wait for the turn to end. */
  mounted(): MountView[] {
    const tools = [...this.tools.values()].map((mount) => this.view(mount, false));
    const slots = (['agentLoop', 'context'] as const).flatMap((slot) => {
      const next = this.slotTarget(slot);
      return next === null ? [] : [this.view(next, next !== this.current.get(slot))];
    });
    return [...tools, ...slots];
  }

  /** Names loaded now or after the turn, in load order; a child agent starts with the same. */
  names(): string[] {
    return this.mounted().map((view) => view.name);
  }

  /** A tool of a loaded tools plugin. */
  tool(plugin: string, name: string): ToolDefinition | undefined {
    return this.tools.get(plugin)?.tools.get(name);
  }

  /** Loads a registered plugin, or a saved one: exactly `pin` when given (what was approved), else its latest version. */
  async load(name: string, by: string, pin?: StoredPin): Promise<MountView> {
    if (this.names().includes(name)) throw violation(`plugin "${name}" is already loaded`);
    // A registered name always means the registered plugin, so a pin can never load unshown saved code under its name.
    const registered = this.registry.get(name);
    const prepared = registered ?? await this.prepare({ name, ...(pin === undefined ? {} : { stored: pin }) });
    const mount = await this.instantiate(prepared);
    try {
      return await this.activate(mount, by);
    } catch (error) {
      await this.dispose(mount);
      throw error;
    }
  }

  async unload(name: string, by: string, reason: string): Promise<void> {
    const tools = this.tools.get(name);
    if (tools !== undefined) {
      await this.log.append({ type: 'mount/unloaded', name, slot: 'tools', by, reason });
      this.tools.delete(name);
      await this.dispose(tools);
      return;
    }
    const slot = (['agentLoop', 'context'] as const).find((key) => this.slotTarget(key)?.prepared.name === name);
    if (slot === undefined) throw violation(`plugin "${name}" is not loaded; only plugins loaded with plugin_load can be unloaded`);
    await this.log.append({ type: 'mount/unloaded', name, slot, by, reason });
    await this.retarget(slot, null);
  }

  /** Called between turns: a waiting loop or context replaces the current one. */
  async applyPending(): Promise<void> {
    for (const [slot, next] of [...this.target]) {
      this.target.delete(slot);
      const previous = this.current.get(slot);
      if (next === previous) continue;
      if (previous !== undefined) {
        this.current.delete(slot);
        await this.dispose(previous);
      }
      if (next === null) continue;
      next.release.push(this.session.provide(slot, next.scope.get(slot)), this.session.attachHooks(next.scope));
      this.current.set(slot, next);
    }
  }

  /** What is loaded now or after the turn, with the pinned version of saved plugins; a child agent starts with the same. */
  refs(): MountRef[] {
    const mounts = [...this.tools.values(), ...(['agentLoop', 'context'] as const).flatMap((slot) => this.slotTarget(slot) ?? [])];
    return mounts.map(({ prepared }) => (prepared.stored === undefined ? { name: prepared.name } : { name: prepared.name, stored: prepared.stored }));
  }

  /** Loads, without logging again, what the log leaves loaded; used on resume and nothing is running yet. */
  async restore(events: readonly SessionEvent[]): Promise<void> {
    for (const ref of mountedRefs(events)) {
      let prepared: PreparedMount;
      try {
        prepared = await this.prepare(ref);
      } catch (error) {
        throw new HarnessError('config_invalid', `the session loaded plugin "${ref.name}", which can no longer be loaded: ${error instanceof Error ? error.message : String(error)}`);
      }
      const mount = await this.instantiate(prepared);
      if (prepared.slot === 'tools') {
        mount.release.push(this.session.attachHooks(mount.scope));
        this.tools.set(ref.name, mount);
      } else this.target.set(prepared.slot, mount);
    }
    await this.applyPending();
  }

  /** A registered plugin by name, or a saved one by its pinned (or latest) version. */
  private async prepare(ref: MountRef): Promise<PreparedMount> {
    const registered = ref.stored === undefined ? this.registry.get(ref.name) : undefined;
    if (registered !== undefined) return registered;
    if (this.store === undefined) throw violation(`no loadable plugin named "${ref.name}"; see plugin_list`);
    const info = await findStored(this.store.store, ref.name, ref.stored);
    return preparedStored({ store: this.store.store, runner: this.session.tryGet('pluginRunner'), events: () => this.log.events }, info);
  }

  /** The handle the kernel's plugin_* tools get; changes are logged as made by the model. */
  handle(): MountHandle {
    return Object.freeze({
      registered: () => this.registered(),
      mounted: () => this.mounted(),
      load: (name: string, pin?: StoredPin) => this.load(name, 'model', pin),
      unload: (name: string) => this.unload(name, 'model', 'unloaded by the agent'),
      search: (query?: string, kind?: StoredPluginKind) => this.search(query, kind),
      save: (spec: PluginSourceSpec) => this.save(spec),
    });
  }

  /** Logs the load, then makes it take effect: tools at once, a loop or context when the turn ends. */
  private async activate(mount: Mounted, by: string): Promise<MountView> {
    const { name, slot, stored } = mount.prepared;
    const pinned = stored === undefined ? {} : { version: stored.version, sha256: stored.sha256 };
    if (slot === 'tools') {
      await this.log.append({ type: 'mount/loaded', name, slot, by, ...pinned });
      mount.release.push(this.session.attachHooks(mount.scope));
      this.tools.set(name, mount);
      return this.view(mount, false);
    }
    const replaced = this.slotTarget(slot);
    if (replaced !== null) await this.log.append({ type: 'mount/unloaded', name: replaced.prepared.name, slot, by, reason: `replaced by ${name}` });
    await this.log.append({ type: 'mount/loaded', name, slot, by, ...pinned });
    await this.retarget(slot, mount);
    return this.view(mount, true);
  }

  private slotTarget(slot: ServiceSlot): Mounted | null {
    const next = this.target.get(slot);
    return next === undefined ? (this.current.get(slot) ?? null) : next;
  }

  /** Sets what a slot holds after the turn, dropping a waiting plugin that never became active. */
  private async retarget(slot: ServiceSlot, next: Mounted | null): Promise<void> {
    const waiting = this.target.get(slot);
    if (waiting != null && waiting !== this.current.get(slot)) await this.dispose(waiting);
    this.target.set(slot, next);
  }

  /** Loads the plugin into its own scope under the session, with its own tool table. */
  private async instantiate(prepared: PreparedMount): Promise<Mounted> {
    const scope = this.session.fork(`mount/${prepared.name}`);
    const tools = createToolRegistry();
    try {
      scope.provide('tools', tools);
      scope.provide('commands', NO_COMMANDS);
      await loadPlugins(scope, [prepared.entry]);
    } catch (error) {
      await scope.dispose();
      throw error;
    }
    return { prepared, scope, tools, release: [] };
  }

  private async dispose(mount: Mounted): Promise<void> {
    for (const release of mount.release.splice(0).reverse()) await release();
    await mount.scope.dispose();
  }

  private view(mount: Mounted, pending: boolean): MountView {
    const tools = mount.tools.list().map(({ name, description, input }) => ({ name, description, input }));
    const { name, slot, stored } = mount.prepared;
    return { name, slot, tools, pending, ...(stored === undefined ? {} : { version: stored.version }) };
  }
}
