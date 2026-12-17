import { mkdir, rm, stat } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { renameWithRetry } from '@unagent/contracts';
import { cloneAt, git } from './git.ts';
import { freeze, loadInstalled, removeFrozen, saveInstalled, scratch, type Installed, type MarketRecord, type PackageRecord } from './installed.ts';
import { scanPackage, type Components } from './scan.ts';
import { fetchPackage, parseMarketplaceSource, readMarketplace, type Marketplace, type MarketplaceEntry } from './sources.ts';

export interface CatalogEntry extends MarketplaceEntry {
  id: string;
  marketplace: string;
  installed: PackageRecord | undefined;
}

export interface PackageError {
  id: string;
  message: string;
  at: string;
}

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const now = (): string => new Date().toISOString();
const exists = (path: string): Promise<boolean> => stat(path).then(() => true, () => false);

/**
 * Marketplaces and installed packages under `home` (~/.unAgent). Every
 * change is saved to installed.json at once and reported to listeners, so
 * skills and commands follow without a restart. One operation at a time.
 */
export class PackageManager {
  private readonly home: string;
  private state: Installed | undefined;
  private readonly markets = new Map<string, Marketplace>();
  private readonly scanned = new Map<string, Components>();
  private readonly listeners = new Set<() => void | Promise<void>>();
  private queue: Promise<unknown> = Promise.resolve();
  readonly errors: PackageError[] = [];

  constructor(home: string) {
    this.home = home;
  }

  private get file(): string {
    return join(this.home, 'installed.json');
  }

  /** Listeners run after each change is saved, and the change resolves only once they finished (commands are registered again). */
  onChange(listener: () => void | Promise<void>): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Runs one change at a time, saves, then tells listeners. */
  private change<T>(run: (state: Installed) => Promise<T>): Promise<T> {
    const next = this.queue.then(async () => {
      await mkdir(this.home, { recursive: true });
      const state = await this.load();
      const result = await run(state);
      await saveInstalled(this.file, state);
      for (const listener of this.listeners) await listener();
      return result;
    });
    this.queue = next.catch(() => undefined);
    return next;
  }

  private async load(): Promise<Installed> {
    this.state ??= await loadInstalled(this.file);
    return this.state;
  }

  async marketplaces(): Promise<MarketRecord[]> {
    return [...(await this.load()).marketplaces];
  }

  async packages(): Promise<PackageRecord[]> {
    return [...(await this.load()).packages];
  }

  private async market(record: MarketRecord): Promise<Marketplace> {
    const cached = this.markets.get(record.name);
    if (cached !== undefined) return cached;
    const read = await readMarketplace(record.dir);
    this.markets.set(record.name, read);
    return read;
  }

  /** Adds a marketplace from `owner/repo[#ref]`, a git URL or a path; a git one is cloned under marketplaces/. */
  addMarketplace(input: string, cwd: string): Promise<MarketRecord> {
    return this.change(async (state) => {
      const source = parseMarketplaceSource(input, cwd);
      const root = join(this.home, 'marketplaces');
      if (source.kind === 'local') {
        const read = await readMarketplace(source.path);
        if (state.marketplaces.some((entry) => entry.name === read.name)) throw new Error(`a marketplace named "${read.name}" is already added`);
        const commit = await git(['rev-parse', 'HEAD'], source.path).catch(() => 'local');
        const record: MarketRecord = { name: read.name, source, dir: source.path, commit, updatedAt: now() };
        state.marketplaces.push(record);
        this.markets.set(read.name, read);
        return record;
      }
      const work = await scratch(root);
      try {
        const commit = await cloneAt(source.url, join(work, 'repo'), source.ref === undefined ? {} : { ref: source.ref });
        const read = await readMarketplace(join(work, 'repo'));
        if (state.marketplaces.some((entry) => entry.name === read.name)) throw new Error(`a marketplace named "${read.name}" is already added`);
        const dir = join(root, read.name);
        await rm(dir, { recursive: true, force: true });
        await renameWithRetry(join(work, 'repo'), dir);
        const record: MarketRecord = { name: read.name, source, dir, commit, updatedAt: now() };
        state.marketplaces.push(record);
        this.markets.set(read.name, read);
        return record;
      } finally {
        await rm(work, { recursive: true, force: true });
      }
    });
  }

  /** A git marketplace is cloned again at its ref; a local one is read again. Installed packages keep their commit. */
  updateMarketplace(name: string): Promise<MarketRecord> {
    return this.change(async (state) => {
      const record = state.marketplaces.find((entry) => entry.name === name);
      if (record === undefined) throw new Error(`no marketplace named "${name}"`);
      this.markets.delete(name);
      if (record.source.kind === 'git') {
        const work = await scratch(join(this.home, 'marketplaces'));
        try {
          record.commit = await cloneAt(record.source.url, join(work, 'repo'), record.source.ref === undefined ? {} : { ref: record.source.ref });
          await readMarketplace(join(work, 'repo'));
          await rm(record.dir, { recursive: true, force: true });
          await renameWithRetry(join(work, 'repo'), record.dir);
        } finally {
          await rm(work, { recursive: true, force: true });
        }
      } else record.commit = await git(['rev-parse', 'HEAD'], record.dir).catch(() => 'local');
      record.updatedAt = now();
      return record;
    });
  }

  /** Removes a marketplace and uninstalls the packages installed from it, like Claude Code. */
  removeMarketplace(name: string): Promise<string[]> {
    return this.change(async (state) => {
      const record = state.marketplaces.find((entry) => entry.name === name);
      if (record === undefined) throw new Error(`no marketplace named "${name}"`);
      const removed = state.packages.filter((entry) => entry.marketplace === name);
      for (const entry of removed) await this.drop(state, entry.id);
      state.marketplaces = state.marketplaces.filter((entry) => entry !== record);
      this.markets.delete(name);
      if (record.source.kind === 'git') await rm(record.dir, { recursive: true, force: true });
      return removed.map((entry) => entry.id);
    });
  }

  /** Every package of every added marketplace; a marketplace that cannot be read is reported in errors. */
  async catalog(): Promise<CatalogEntry[]> {
    const state = await this.load();
    const out: CatalogEntry[] = [];
    for (const record of state.marketplaces) {
      try {
        for (const entry of (await this.market(record)).entries) {
          const id = `${entry.name}@${record.name}`;
          out.push({ ...entry, id, marketplace: record.name, installed: state.packages.find((item) => item.id === id) });
        }
      } catch (error) {
        this.report(record.name, error);
      }
    }
    return out;
  }

  async entry(id: string): Promise<CatalogEntry | undefined> {
    return (await this.catalog()).find((entry) => entry.id === id);
  }

  /**
   * Fetches the package into packages/<name>@<commit>/, makes it read-only
   * and records it enabled. Installing the same commit again reuses the
   * directory. A failure is reported in errors and rethrown.
   */
  install(id: string): Promise<PackageRecord> {
    return this.change(async (state) => {
      try {
        const entry = (await this.catalog()).find((item) => item.id === id);
        if (entry === undefined) throw new Error(`no package "${id}" in the added marketplaces`);
        const market = state.marketplaces.find((item) => item.name === entry.marketplace) as MarketRecord;
        const root = join(this.home, 'packages');
        const work = await scratch(root);
        try {
          const commit = await fetchPackage(entry, market.dir, market.commit, join(work, 'files'), join(work, 'git'));
          const dir = join(root, `${entry.name}@${commit.slice(0, 12)}`);
          if (!(await exists(dir))) {
            await renameWithRetry(join(work, 'files'), dir);
            await freeze(dir);
          }
          const record: PackageRecord = { id, name: entry.name, marketplace: entry.marketplace, commit, dir, enabled: true, installedAt: now() };
          const previous = state.packages.find((item) => item.id === id);
          state.packages = [...state.packages.filter((item) => item.id !== id), record];
          if (previous !== undefined && previous.dir !== dir && !state.packages.some((item) => item.dir === previous.dir)) await removeFrozen(previous.dir);
          this.scanned.delete(id);
          return record;
        } finally {
          await rm(work, { recursive: true, force: true });
        }
      } catch (error) {
        this.report(id, error);
        throw error;
      }
    });
  }

  uninstall(id: string): Promise<void> {
    return this.change(async (state) => {
      if (!state.packages.some((item) => item.id === id)) throw new Error(`"${id}" is not installed`);
      await this.drop(state, id);
    });
  }

  private async drop(state: Installed, id: string): Promise<void> {
    const record = state.packages.find((item) => item.id === id);
    state.packages = state.packages.filter((item) => item.id !== id);
    this.scanned.delete(id);
    if (record !== undefined && !state.packages.some((item) => item.dir === record.dir)) await removeFrozen(record.dir);
  }

  setEnabled(id: string, enabled: boolean): Promise<void> {
    return this.change(async (state) => {
      const record = state.packages.find((item) => item.id === id);
      if (record === undefined) throw new Error(`"${id}" is not installed`);
      record.enabled = enabled;
    });
  }

  /** What an installed package contains; read once per installed commit. */
  async components(record: PackageRecord): Promise<Components> {
    const cached = this.scanned.get(record.id);
    if (cached !== undefined) return cached;
    const components = await scanPackage(record.dir, record.name);
    this.scanned.set(record.id, components);
    return components;
  }

  /** Components of every enabled package; one that cannot be read is skipped and reported. */
  async enabled(): Promise<{ record: PackageRecord; components: Components }[]> {
    const out: { record: PackageRecord; components: Components }[] = [];
    for (const record of (await this.load()).packages.filter((item) => item.enabled)) {
      try {
        out.push({ record, components: await this.components(record) });
      } catch (error) {
        this.report(record.id, error);
      }
    }
    return out;
  }

  /** Components of a package before install: read in place for a path source; null for git sources, which must be fetched first. */
  async preview(entry: CatalogEntry): Promise<Components | null> {
    if (entry.source.source !== 'path') return null;
    const market = (await this.load()).marketplaces.find((item) => item.name === entry.marketplace);
    if (market === undefined) return null;
    const root = resolve(market.dir, entry.source.path);
    const rel = relative(market.dir, root);
    if (rel.startsWith('..') || isAbsolute(rel)) return null;
    return scanPackage(root, entry.name).catch(() => null);
  }

  report(id: string, error: unknown): void {
    this.errors.unshift({ id, message: message(error), at: now() });
    this.errors.splice(50);
  }
}
