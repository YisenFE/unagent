import { HarnessError } from '@unagent/contracts';

/** Operator [sandbox] defaults for the OS shell isolation layer. */
export interface SandboxSettings {
  /** auto uses the OS sandbox when available; off runs the native shell. */
  mode: 'auto' | 'off';
  /** Allow outbound network for sandboxed commands (default false). */
  network: boolean;
  /** Extra directories sandboxed commands may write to, besides cwd/tmp. */
  writable: string[];
}

export const DEFAULT_SANDBOX_SETTINGS: SandboxSettings = { mode: 'auto', network: false, writable: [] };

/** Validates the [sandbox] table (already confirmed to be a table by the caller). */
export const parseSandboxSettings = (table: Record<string, unknown>): SandboxSettings => {
  const mode = table.mode === undefined ? 'auto' : table.mode;
  if (mode !== 'auto' && mode !== 'off') throw new HarnessError('config_invalid', 'sandbox.mode must be one of auto, off');
  const network = table.network === undefined ? false : table.network;
  if (typeof network !== 'boolean') throw new HarnessError('config_invalid', 'sandbox.network must be a boolean');
  const writable = Array.isArray(table.writable)
    ? table.writable.filter((entry): entry is string => typeof entry === 'string')
    : [];
  return { mode: mode as 'auto' | 'off', network: network as boolean, writable };
};
