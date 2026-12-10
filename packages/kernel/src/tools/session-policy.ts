import { HarnessError, type SessionApprovalMode, type SessionApprovalPolicy, type SessionEvent } from '@unagent/contracts';

const MODES: readonly SessionApprovalMode[] = ['ask', 'read-only', 'allow-all'];
const TOOL_NAME = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;

const toolList = (value: unknown, field: string): string[] => {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || !TOOL_NAME.test(item))) {
    throw new HarnessError('config_invalid', `session approval ${field} must be a list of tool names`);
  }
  return [...new Set(value as string[])];
};

/** Validates a policy from a plugin at run time; a tool in both lists stays only in denyTools. */
export const normalizePolicy = (policy: SessionApprovalPolicy): SessionApprovalPolicy => {
  if (policy.mode !== undefined && !MODES.includes(policy.mode)) {
    throw new HarnessError('config_invalid', `session approval mode must be one of ${MODES.join(', ')}`);
  }
  const denyTools = toolList(policy.denyTools, 'denyTools');
  const allowTools = toolList(policy.allowTools, 'allowTools').filter((tool) => !denyTools.includes(tool));
  return { ...(policy.mode === undefined ? {} : { mode: policy.mode }), allowTools, denyTools };
};

/** The override in effect after replaying a log: the last approval/policy-changed wins. */
export const latestPolicy = (events: readonly SessionEvent[]): SessionApprovalPolicy | null => {
  let policy: SessionApprovalPolicy | null = null;
  for (const event of events) if (event.type === 'approval/policy-changed') policy = event.policy;
  return policy;
};

/**
 * The non-logged policy a fresh settings `approval.mode` seed contributes.
 * Empty lists keep the approver service's baseline allow/deny lists in force.
 */
export const seededApprovalPolicy = (mode: SessionApprovalMode | null): SessionApprovalPolicy | null =>
  mode === null ? null : { mode, allowTools: [], denyTools: [] };

/** Policy the approval pipeline should use: logged user override, else settings seed. */
export const effectiveApprovalPolicyValue = (
  user: SessionApprovalPolicy | null,
  seedMode: SessionApprovalMode | null,
): SessionApprovalPolicy | null => user ?? seededApprovalPolicy(seedMode);

/** Status-display mode: user override > settings seed > approver service baseline. */
export const effectiveApprovalMode = (
  userMode: string | undefined,
  seedMode: SessionApprovalMode | null,
  baselineMode: string | undefined,
): string | undefined => userMode ?? seedMode ?? baselineMode;
