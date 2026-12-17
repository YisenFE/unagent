import { HarnessError, renameWithRetry } from '@unagent/contracts';
import { randomBytes } from 'node:crypto';
import { mkdir, open, readFile, readdir, realpath, rm, stat, unlink } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';

const escape = (message: string): never => {
  throw new HarnessError('workspace_escape', message);
};

/** Root-jailed async filesystem. Public callers pass controlled relative parts, never raw user paths. */
export class SafeFs {
  readonly root: string;

  private constructor(root: string) {
    this.root = root;
  }

  static async open(dir: string): Promise<SafeFs> {
    await mkdir(dir, { recursive: true });
    const root = await realpath(dir);
    return new SafeFs(root);
  }

  resolve(parts: readonly string[]): string {
    const target = resolve(this.root, ...parts);
    const rel = relative(this.root, target);
    if (rel === '..' || rel.startsWith(`..${sep}`)) {
      return escape(`memory path escapes root: ${target}`);
    }
    if (target !== this.root && !target.startsWith(this.root + sep)) escape(`memory path escapes root: ${target}`);
    return target;
  }

  async canonicalInside(target: string): Promise<string> {
    try {
      const canonical = await realpath(target);
      if (canonical !== this.root && !canonical.startsWith(this.root + sep)) return escape('symlink target escapes memory root');
      return canonical;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return target;
      throw error;
    }
  }

  async writeAtomic(parts: readonly string[], content: string): Promise<string> {
    const target = this.resolve(parts);
    const dir = dirname(target);
    await mkdir(dir, { recursive: true });
    const canonicalDir = await realpath(dir);
    if (canonicalDir !== this.root && !canonicalDir.startsWith(this.root + sep)) return escape('write directory escapes memory root');
    const base = target.split(sep).pop();
    if (!base || base === '.' || base === '..') return escape('invalid memory file name');
    const finalPath = join(canonicalDir, base);
    await this.canonicalInside(finalPath);
    const temp = join(canonicalDir, `.${base}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`);
    let handle: Awaited<ReturnType<typeof open>> | undefined;
    try {
      handle = await open(temp, 'wx', 0o600);
      await handle.writeFile(content, 'utf8');
      await handle.sync();
    } catch (error) {
      await handle?.close().catch(() => undefined);
      await unlink(temp).catch(() => undefined);
      throw error;
    }
    await handle.close();
    await renameWithRetry(temp, finalPath);
    try {
      const dirHandle = await open(canonicalDir, 'r');
      try { await dirHandle.sync(); } finally { await dirHandle.close(); }
    } catch {
      // Some platforms/filesystems do not support directory fsync; file data was already synced.
    }
    return finalPath;
  }

  /** Removes interrupted writeAtomic leftovers such as `.<file>.<pid>.<rand>.tmp`. */
  async cleanupTempFiles(): Promise<string[]> {
    const removed: string[] = [];
    const walk = async (current: string): Promise<void> => {
      let entries;
      try { entries = await readdir(current, { withFileTypes: true }); } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
        throw error;
      }
      for (const entry of entries) {
        const full = join(current, entry.name);
        if (entry.isDirectory()) {
          await walk(full);
          continue;
        }
        const isTemp = entry.isFile() && entry.name.startsWith('.') && (entry.name.endsWith('.tmp') || entry.name.endsWith('.temp'));
        if (isTemp) {
          await unlink(full);
          removed.push(full);
        }
      }
    };
    await walk(this.root);
    return removed.sort();
  }

  async writeJson(parts: readonly string[], value: unknown): Promise<string> {
    return this.writeAtomic(parts, `${JSON.stringify(value, null, 2)}\n`);
  }

  async readText(parts: readonly string[]): Promise<string> {
    const target = this.resolve(parts);
    const canonical = await this.canonicalInside(target);
    return readFile(canonical, 'utf8');
  }

  async readJson<T>(parts: readonly string[], guard: (value: unknown) => value is T): Promise<T> {
    const parsed: unknown = JSON.parse(await this.readText(parts));
    if (!guard(parsed)) throw new Error(`invalid memory JSON: ${parts.join('/')}`);
    return parsed;
  }

  async exists(parts: readonly string[]): Promise<boolean> {
    try {
      await stat(this.resolve(parts));
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw error;
    }
  }

  async remove(parts: readonly string[]): Promise<void> {
    const target = this.resolve(parts);
    await this.canonicalInside(target);
    try { await unlink(target); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }

  async rmTree(parts: readonly string[]): Promise<void> {
    const target = this.resolve(parts);
    if (target === this.root) throw new Error('refusing to remove memory root');
    await rm(target, { recursive: true, force: true });
  }

  async listFiles(dirParts: readonly string[]): Promise<string[]> {
    const dir = this.resolve(dirParts);
    let entries;
    try { entries = await readdir(dir, { withFileTypes: true }); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
    const result: string[] = [];
    for (const entry of entries) {
      if (entry.name.startsWith('.tmp') || entry.name.endsWith('.tmp')) continue;
      const full = join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        const canonical = await this.canonicalInside(full);
        const stats = await stat(canonical);
        if (stats.isFile()) result.push(full);
      } else if (entry.isFile()) result.push(full);
    }
    return result.sort();
  }

  async walkFiles(dirParts: readonly string[], extension?: string): Promise<string[]> {
    const dir = this.resolve(dirParts);
    const result: string[] = [];
    const walk = async (current: string): Promise<void> => {
      let entries;
      try { entries = await readdir(current, { withFileTypes: true }); } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
        throw error;
      }
      for (const entry of entries) {
        if (entry.name.startsWith('.') || entry.name === 'locks') continue;
        const full = join(current, entry.name);
        if (entry.isSymbolicLink()) continue;
        if (entry.isDirectory()) await walk(full);
        else if (!extension || entry.name.endsWith(extension)) result.push(full);
      }
    };
    await walk(dir);
    return result.sort();
  }
}
