import { createHash } from 'node:crypto';
import { chmod, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { HarnessError, STORED_PLUGIN_KINDS, type PluginSourceSpec, type PluginStore, type StoredPluginInfo } from '@unagent/contracts';

const NAME = /^[a-z][a-z0-9-]{0,31}$/;
const VERSION_DIR = /^[1-9][0-9]{0,5}$/;
export const MAX_SOURCE_CHARS = 200_000;
const MAX_TEXT = 2_000;
const SOURCE_FILE = 'index.mjs';
const MANIFEST_FILE = 'manifest.json';

const refuse = (message: string): HarnessError => new HarnessError('contract_violation', `plugin not saved: ${message}`);

export const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

/** Module specifiers in static imports and re-exports. */
const STATIC_IMPORT = /\b(?:import|export)\b[^'"`;]*?\bfrom\s*['"]([^'"]+)['"]|\bimport\s*['"]([^'"]+)['"]/g;

/**
 * A first filter before anything is saved: only `node:` built-ins, no
 * dynamic import and no require. It reads text, so it is not a security
 * boundary; the process that later runs a plugin enforces the real limits.
 */
export const checkSource = (source: string): void => {
  if (source.length === 0) throw refuse('the source is empty');
  if (source.length > MAX_SOURCE_CHARS) throw refuse(`the source is longer than ${MAX_SOURCE_CHARS} characters`);
  if (/\bimport\s*\(/.test(source)) throw refuse('dynamic import() is not allowed; use static imports of node: built-ins');
  if (/\brequire\s*\(/.test(source)) throw refuse('require() is not allowed; use static imports of node: built-ins');
  if (!/\bexport\s+default\b/.test(source)) throw refuse('the module needs a default export');
  for (const match of source.matchAll(STATIC_IMPORT)) {
    const specifier = match[1] ?? match[2] ?? '';
    if (!specifier.startsWith('node:')) throw refuse(`it imports "${specifier}"; only node: built-ins may be imported`);
  }
};

const checkSpec = (spec: PluginSourceSpec): void => {
  if (typeof spec.name !== 'string' || !NAME.test(spec.name)) throw refuse('name must be lowercase letters, digits and dashes, starting with a letter, at most 32 characters');
  if (!STORED_PLUGIN_KINDS.includes(spec.kind)) throw refuse(`kind must be one of ${STORED_PLUGIN_KINDS.join(', ')}`);
  for (const key of ['description', 'whenToUse'] as const) {
    const value = spec[key];
    if (typeof value !== 'string' || value.trim() === '' || value.length > MAX_TEXT) throw refuse(`${key} must be a non-empty text of at most ${MAX_TEXT} characters`);
  }
  if (typeof spec.source !== 'string') throw refuse('source must be a string');
  checkSource(spec.source);
};

const isMissing = (error: unknown): boolean => (error as NodeJS.ErrnoException).code === 'ENOENT';

const readManifest = async (dir: string): Promise<StoredPluginInfo | undefined> => {
  try {
    return JSON.parse(await readFile(join(dir, MANIFEST_FILE), 'utf8')) as StoredPluginInfo;
  } catch (error) {
    // A version directory without a manifest is a save that did not finish; it is not a version.
    if (isMissing(error)) return undefined;
    throw error;
  }
};

/**
 * Plugins under `<dir>/<name>/<version>/`: `index.mjs` and `manifest.json`
 * with its sha256. A version directory is created exclusively, files are
 * written once and made read-only, and the manifest is written last, so a
 * version is either complete or absent.
 */
export class LocalPluginStore implements PluginStore {
  readonly contract = 'plugin-store@1' as const;
  private readonly dir: string;
  private readonly now: () => Date;

  constructor(dir: string, now: () => Date = () => new Date()) {
    this.dir = dir;
    this.now = now;
  }

  async list(options: { all?: boolean } = {}): Promise<StoredPluginInfo[]> {
    const out: StoredPluginInfo[] = [];
    for (const name of (await this.entries(this.dir)).filter((entry) => NAME.test(entry)).sort()) {
      const versions = await this.versions(name);
      out.push(...(options.all === true ? versions : versions.slice(-1)));
    }
    return out;
  }

  async get(name: string, version?: number): Promise<StoredPluginInfo | undefined> {
    if (!NAME.test(name)) return undefined;
    const versions = await this.versions(name);
    return version === undefined ? versions.at(-1) : versions.find((info) => info.version === version);
  }

  async save(spec: PluginSourceSpec, createdBy: StoredPluginInfo['createdBy']): Promise<StoredPluginInfo> {
    checkSpec(spec);
    await mkdir(join(this.dir, spec.name), { recursive: true });
    const latest = (await this.entries(join(this.dir, spec.name))).filter((entry) => VERSION_DIR.test(entry)).map(Number);
    let version = Math.max(0, ...latest) + 1;
    // mkdir without `recursive` fails when the directory exists, so two saves never share a version.
    for (;; version += 1) {
      try {
        await mkdir(join(this.dir, spec.name, String(version)));
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
    }
    const dir = join(this.dir, spec.name, String(version));
    const info: StoredPluginInfo = {
      name: spec.name, version, kind: spec.kind, description: spec.description, whenToUse: spec.whenToUse,
      sha256: sha256(spec.source), createdAt: this.now().toISOString(), createdBy: { sessionId: createdBy.sessionId, agent: createdBy.agent },
    };
    await writeFile(join(dir, SOURCE_FILE), spec.source, { encoding: 'utf8', flag: 'wx', mode: 0o444 });
    await writeFile(join(dir, MANIFEST_FILE), `${JSON.stringify(info, null, 2)}\n`, { encoding: 'utf8', flag: 'wx', mode: 0o444 });
    await chmod(dir, 0o555);
    return info;
  }

  async read(info: Pick<StoredPluginInfo, 'name' | 'version' | 'sha256'>): Promise<string> {
    if (!NAME.test(info.name) || !Number.isInteger(info.version) || info.version < 1) throw new HarnessError('contract_violation', `no saved plugin ${info.name}@${info.version}`);
    const source = await readFile(join(this.dir, info.name, String(info.version), SOURCE_FILE), 'utf8');
    if (sha256(source) !== info.sha256) {
      throw new HarnessError('log_corrupt', `plugin ${info.name}@${info.version} was changed after it was saved (sha256 mismatch); refusing it`);
    }
    return source;
  }

  private async versions(name: string): Promise<StoredPluginInfo[]> {
    const out: StoredPluginInfo[] = [];
    for (const entry of (await this.entries(join(this.dir, name))).filter((value) => VERSION_DIR.test(value)).map(Number).sort((a, b) => a - b)) {
      const info = await readManifest(join(this.dir, name, String(entry)));
      if (info !== undefined && info.name === name && info.version === entry) out.push(info);
    }
    return out;
  }

  private async entries(dir: string): Promise<string[]> {
    try {
      return await readdir(dir);
    } catch (error) {
      if (isMissing(error)) return [];
      throw error;
    }
  }
}
