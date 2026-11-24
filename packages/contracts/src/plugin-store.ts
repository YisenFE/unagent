/** What a model-written plugin may be: tools, or an agent loop. */
export type StoredPluginKind = 'tool' | 'loop';
export const STORED_PLUGIN_KINDS: readonly StoredPluginKind[] = ['tool', 'loop'];

export const PLUGIN_STORE_CONTRACTS = ['plugin-store@1'] as const;

/** One saved version of a model-written plugin. A saved version never changes; a change is a new version. */
export interface StoredPluginInfo {
  name: string;
  version: number;
  kind: StoredPluginKind;
  description: string;
  /** When an agent should pick it, so a later agent can tell whether it fits before writing a new one. */
  whenToUse: string;
  /** sha256 (hex) of the source; reading refuses a file that no longer matches. */
  sha256: string;
  /** ISO time. */
  createdAt: string;
  /** The agent that saved it. */
  createdBy: { sessionId: string; agent: string };
}

export interface PluginSourceSpec {
  name: string;
  kind: StoredPluginKind;
  description: string;
  whenToUse: string;
  /** A self-contained ES module; it may import only `node:` built-ins. */
  source: string;
}

/**
 * Where model-written plugins are saved, e.g. ~/.unAgent/plugins. The store
 * only keeps and checks files; it never runs them.
 */
export interface PluginStore {
  readonly contract: (typeof PLUGIN_STORE_CONTRACTS)[number];
  /** The latest version of every plugin, or every version with `all`. */
  list(options?: { all?: boolean }): Promise<StoredPluginInfo[]>;
  /** A version, or the latest when `version` is omitted. */
  get(name: string, version?: number): Promise<StoredPluginInfo | undefined>;
  /** Checks the source (size, imports, syntax) and saves it as the next version; throws HarnessError(contract_violation) with the reason when it is refused. */
  save(spec: PluginSourceSpec, createdBy: StoredPluginInfo['createdBy']): Promise<StoredPluginInfo>;
  /** The source of a saved version after checking it still hashes to `sha256`; throws HarnessError(log_corrupt) when it does not. */
  read(info: Pick<StoredPluginInfo, 'name' | 'version' | 'sha256'>): Promise<string>;
}
