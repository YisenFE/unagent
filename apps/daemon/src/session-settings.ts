import type { SessionConfig } from '@unagent/kernel';
import type { Settings } from './settings.ts';

/**
 * Operator settings that are re-read for every new session and captured in
 * that session's `runtimeConfig` (the Codex-style fresh-config-per-thread
 * semantics). The returned partial is merged over the daemon startup config.
 *
 * Keys absent here are consumed while constructing process-level plugins
 * (models directory, MCP, memory store, ...) and still require a daemon
 * restart; see `settings-policy.ts` for the restart hash.
 */
export const sessionConfigFromSettings = (settings: Settings): Partial<SessionConfig> => ({
  ...(settings.maxSteps === undefined ? {} : { maxSteps: settings.maxSteps }),
  // approval.mode always has a validated default (read-only); the kernel seeds
  // it as the session mode while the approver's allow/deny lists stay baseline.
  approvalMode: settings.approval.mode,
});
