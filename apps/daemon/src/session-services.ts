import type { Scope, SessionConfig } from '@unagent/kernel';

/**
 * Kernel `provideSessionServices` hook for the default daemon profile.
 *
 * When the session carries a fresh approval baseline (re-resolved from
 * settings at creation), shadow the process-level `approver` with one built
 * from that baseline via the shared `approvalHub`. The hub keeps a single
 * interactive inbox, so client `approval.respond` routing is unchanged.
 * Profiles without the approval hub or a session-provided approver keep the
 * process-level service.
 */
export const provideApprovalSession = (scope: Scope, config: SessionConfig): void => {
  const baseline = config.approvalBaseline;
  if (baseline === null || baseline === undefined) return;
  // A composition plugin already supplied a session-local approver; let it win.
  if (scope.ownsService('approver')) return;
  const hub = scope.tryGet('approvalHub');
  if (hub === undefined) return;
  scope.provide('approver', hub.approverFor(baseline));
};
