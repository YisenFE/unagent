import { HarnessError, type ApprovalPolicyInfo, type Approver, type SessionApprovalMode, type SessionApprovalPolicy, type SessionEvent } from '@unagent/contracts';

const MODES: readonly SessionApprovalMode[] = ['ask', 'read-only', 'allow-all'];
const TOOL_NAME = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;

const toolList = (value: unknown, field: string): string[] => {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || !TOOL_NAME.test(item))) {
    throw new HarnessError('config_invalid', `session approval ${field} must be a list of tool names`);
  }
  return [...new Set(value as string[])];
};

const SANDBOX_STATES = ['on', 'off'] as const;
const FS_SCOPES = ['workspace', 'full'] as const;

/** Validates a policy from a plugin at run time; a tool in both lists stays only in denyTools. */
export const normalizePolicy = (policy: SessionApprovalPolicy): SessionApprovalPolicy => {
  if (policy.mode !== undefined && !MODES.includes(policy.mode)) {
    throw new HarnessError('config_invalid', `session approval mode must be one of ${MODES.join(', ')}`);
  }
  if (policy.sandbox !== undefined && !(SANDBOX_STATES as readonly string[]).includes(policy.sandbox)) {
    throw new HarnessError('config_invalid', 'session approval sandbox must be one of on, off');
  }
  if (policy.fsScope !== undefined && !(FS_SCOPES as readonly string[]).includes(policy.fsScope)) {
    throw new HarnessError('config_invalid', 'session approval fsScope must be one of workspace, full');
  }
  const denyTools = toolList(policy.denyTools, 'denyTools');
  const allowTools = toolList(policy.allowTools, 'allowTools').filter((tool) => !denyTools.includes(tool));
  return {
    ...(policy.mode === undefined ? {} : { mode: policy.mode }),
    allowTools,
    denyTools,
    ...(policy.sandbox === undefined ? {} : { sandbox: policy.sandbox }),
    ...(policy.fsScope === undefined ? {} : { fsScope: policy.fsScope }),
  };
};

/** Shell/file isolation resolved from the prompt mode plus explicit overrides. */
export interface IsolationChoice {
  sandbox: 'on' | 'off';
  useFullFs: boolean;
}

export const isolationForMode = (
  mode: string | undefined,
  overrides: { sandbox?: 'on' | 'off'; fsScope?: 'workspace' | 'full' },
): IsolationChoice => {
  const fullAccess = mode === 'allow-all';
  const sandbox = overrides.sandbox ?? (fullAccess ? 'off' : 'on');
  let useFullFs = fullAccess;
  if (overrides.fsScope !== undefined) useFullFs = overrides.fsScope === 'full';
  return { sandbox, useFullFs };
};

/** The override in effect after replaying a log: the last approval/policy-changed wins. */
export const latestPolicy = (events: readonly SessionEvent[]): SessionApprovalPolicy | null => {
  let policy: SessionApprovalPolicy | null = null;
  for (const event of events) if (event.type === 'approval/policy-changed') policy = event.policy;
  return policy;
};

/**
 * Status-display approval info: the session-scoped approver's description
 * (fresh settings baseline) with the logged user mode winning when present.
 */
export const sessionApprovalInfo = (approver: Approver | undefined, userMode: string | undefined): ApprovalPolicyInfo | null => {
  if (approver === undefined) return null;
  const described = approver.describe?.() ?? { mode: 'custom', allowTools: [], denyTools: [] };
  return { ...described, mode: userMode ?? described.mode };
};
