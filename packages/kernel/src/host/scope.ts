import { HarnessError, type Disposer, type ServiceKey, type Services } from '@unagent/contracts';

/**
 * Service container node. Lookups walk up to the root; a child may shadow a
 * parent service. Disposal runs children first, then own disposers in LIFO order.
 */
export class Scope {
  readonly name: string;
  readonly parent: Scope | undefined;
  private readonly services = new Map<string, unknown>();
  private readonly disposers: Disposer[] = [];
  private readonly children = new Set<Scope>();
  private readonly hookTable = new Map<string, unknown[]>();
  private disposed = false;

  constructor(name: string, parent?: Scope) {
    this.name = name;
    this.parent = parent;
  }

  fork(name: string): Scope {
    this.assertLive();
    const child = new Scope(`${this.name}/${name}`, this);
    this.children.add(child);
    return child;
  }

  ownsService(key: ServiceKey): boolean {
    return this.services.has(key);
  }

  provide<K extends ServiceKey>(key: K, impl: Services[K]): Disposer {
    this.assertLive();
    if (this.services.has(key)) {
      throw new HarnessError('plugin_duplicate_service', `service "${key}" is already provided in scope ${this.name}`);
    }
    this.services.set(key, impl);
    return () => {
      if (this.services.get(key) === impl) this.services.delete(key);
    };
  }

  tryGet<K extends ServiceKey>(key: K): Services[K] | undefined {
    if (this.services.has(key)) return this.services.get(key) as Services[K];
    return this.parent?.tryGet(key);
  }

  get<K extends ServiceKey>(key: K): Services[K] {
    const service = this.tryGet(key);
    if (service === undefined) throw new HarnessError('service_missing', `service "${key}" is not available in scope ${this.name}`);
    return service;
  }

  addHook(name: string, handler: unknown): Disposer {
    this.assertLive();
    const list = this.hookTable.get(name) ?? [];
    list.push(handler);
    this.hookTable.set(name, list);
    return () => {
      const index = list.indexOf(handler);
      if (index >= 0) list.splice(index, 1);
    };
  }

  /** Handlers from the root down to this scope, in registration order. */
  hooks(name: string): unknown[] {
    const own = this.hookTable.get(name) ?? [];
    return [...(this.parent?.hooks(name) ?? []), ...own];
  }

  defer(disposer: Disposer): void {
    this.assertLive();
    this.disposers.push(disposer);
  }

  get isDisposed(): boolean {
    return this.disposed;
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    const errors: unknown[] = [];
    for (const child of [...this.children].reverse()) {
      await child.dispose().catch((error: unknown) => errors.push(error));
    }
    this.children.clear();
    while (this.disposers.length > 0) {
      const disposer = this.disposers.pop();
      try {
        await disposer?.();
      } catch (error) {
        errors.push(error);
      }
    }
    this.parent?.children.delete(this);
    if (errors.length > 0) throw new AggregateError(errors, `scope ${this.name} disposed with errors`);
  }

  private assertLive(): void {
    if (this.disposed) throw new HarnessError('session_closed', `scope ${this.name} is disposed`);
  }
}
