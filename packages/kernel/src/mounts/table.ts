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

/**
 * The names a log leaves loaded, per slot, in load order. A later load in a
 * loop or context slot replaces the earlier one; an unload clears it.
 */
export const mountedNames = (events: readonly SessionEvent[]): string[] => {
  const tools: string[] = [];
  const slots = new Map<ServiceSlot, string>();
  for (const event of events) {
    if (event.type === 'mount/loaded') {
      if (event.slot === 'tools') tools.push(event.name);
      else slots.set(event.slot, event.name);
    } else if (event.type === 'mount/unloaded') {
      const index = tools.indexOf(event.name);
      if (index >= 0) tools.splice(index, 1);
      if (event.slot !== 'tools' && slots.get(event.slot) === event.name) slots.delete(event.slot);
    }
  }
  return [...tools, ...slots.values()];
};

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
    return store.save(spec, createdBy);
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

  async load(name: string, by: string): Promise<MountView> {
    const prepared = this.registry.get(name);
    if (prepared === undefined) throw violation(`no loadable plugin named "${name}"; see plugin_list`);
    if (this.names().includes(name)) throw violation(`plugin "${name}" is already loaded`);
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

  /** Loads, without logging again, what the log leaves loaded; used on resume and nothing is running yet. */
  async restore(events: readonly SessionEvent[]): Promise<void> {
    for (const name of mountedNames(events)) {
      const prepared = this.registry.get(name);
      if (prepared === undefined) throw new HarnessError('config_invalid', `the session loaded plugin "${name}", which is no longer registered`);
      const mount = await this.instantiate(prepared);
      if (prepared.slot === 'tools') {
        mount.release.push(this.session.attachHooks(mount.scope));
        this.tools.set(name, mount);
      } else this.target.set(prepared.slot, mount);
    }
    await this.applyPending();
  }

  /** The handle the kernel's plugin_* tools get; changes are logged as made by the model. */
  handle(): MountHandle {
    return Object.freeze({
      registered: () => this.registered(),
      mounted: () => this.mounted(),
      load: (name: string) => this.load(name, 'model'),
      unload: (name: string) => this.unload(name, 'model', 'unloaded by the agent'),
      search: (query?: string, kind?: StoredPluginKind) => this.search(query, kind),
      save: (spec: PluginSourceSpec) => this.save(spec),
    });
  }

  /** Logs the load, then makes it take effect: tools at once, a loop or context when the turn ends. */
  private async activate(mount: Mounted, by: string): Promise<MountView> {
    const { name, slot } = mount.prepared;
    if (slot === 'tools') {
      await this.log.append({ type: 'mount/loaded', name, slot, by });
      mount.release.push(this.session.attachHooks(mount.scope));
      this.tools.set(name, mount);
      return this.view(mount, false);
    }
    const replaced = this.slotTarget(slot);
    if (replaced !== null) await this.log.append({ type: 'mount/unloaded', name: replaced.prepared.name, slot, by, reason: `replaced by ${name}` });
    await this.log.append({ type: 'mount/loaded', name, slot, by });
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
    return { name: mount.prepared.name, slot: mount.prepared.slot, tools, pending };
  }
}
