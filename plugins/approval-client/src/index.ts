import {
  HarnessError,
  configObject,
  definePlugin,
  type ApprovalInbox,
  type ApprovalPolicyConfig,
  type ApprovalRequest,
  type ApprovalResponse,
  type Approver,
} from '@unagent/contracts';

/**
 * `ask`: every call waits for a client. `read-only`: tools annotated readOnly
 * run without asking. `allow-all`: every call is allowed without asking.
 */
export type ApprovalMode = 'ask' | 'read-only' | 'allow-all';
export const APPROVAL_MODES: readonly ApprovalMode[] = ['ask', 'read-only', 'allow-all'];

export type ApprovalClientConfig = ApprovalPolicyConfig;

interface Waiting {
  request: ApprovalRequest;
  resolve: (response: ApprovalResponse) => void;
}

const PLUGIN = 'approval-client';

/** Safety guards force a client prompt unless the operator disabled them. */
const guardRequiresPrompt = (config: ApprovalClientConfig, request: ApprovalRequest): boolean =>
  request.guard !== undefined && config.allowCriticalRemoval !== true;

/** Policy answer, or null when a client has to decide. */
export const policyDecision = (config: ApprovalClientConfig, request: ApprovalRequest): ApprovalResponse | null => {
  const session = request.session;
  // Deny lists always win; the session override adds to the profile's lists and may replace its mode.
  if (config.denyTools.includes(request.toolName) || session?.denyTools.includes(request.toolName) === true) {
    return { decision: 'deny', scope: 'once', by: `${PLUGIN}:deny-list` };
  }
  // Safety guards survive allow-all and allow rules (Claude Code parity): the
  // call falls through to the client unless the operator explicitly disabled it.
  if (guardRequiresPrompt(config, request)) return null;
  // ask_human already presents the actual user decision UI and has no side effect.
  if (request.toolName === 'ask_human') return { decision: 'allow', scope: 'once', by: `${PLUGIN}:interactive-tool` };
  if (config.allowTools.includes(request.toolName) || session?.allowTools.includes(request.toolName) === true) {
    return { decision: 'allow', scope: 'once', by: `${PLUGIN}:allow-list` };
  }
  const mode = session?.mode ?? config.mode;
  if (mode === 'allow-all') return { decision: 'allow', scope: 'once', by: `${PLUGIN}:allow-all` };
  if (mode === 'read-only' && request.annotations.readOnly === true && request.risk === 'low') {
    return { decision: 'allow', scope: 'once', by: `${PLUGIN}:read-only` };
  }
  return null;
};

/**
 * Shared interactive registry. Every approver produced by {@link approverFor}
 * registers unresolved requests in the same waiting map, so the root
 * `approvalInbox` (and daemon `approval.respond`) resolves session-scoped
 * approvers too.
 */
export interface ApprovalHub {
  inbox: ApprovalInbox;
  approverFor(config: ApprovalClientConfig): Approver;
}

/** Creates the shared inbox and a factory for config-bound approvers. */
export const createApprovalHub = (): ApprovalHub => {
  const waiting = new Map<string, Waiting>();
  const approverFor = (config: ApprovalClientConfig): Approver => ({
    describe: () => ({
      mode: config.mode,
      allowTools: [...config.allowTools],
      denyTools: [...config.denyTools],
      ...(config.sandbox === undefined ? {} : { sandbox: config.sandbox }),
      ...(config.fsScope === undefined ? {} : { fsScope: config.fsScope }),
    }),
    request(request, signal) {
      const decided = policyDecision(config, request);
      if (decided !== null) return Promise.resolve(decided);
      return new Promise((resolve, reject) => {
        waiting.set(request.requestId, { request, resolve });
        signal.addEventListener('abort', () => {
          waiting.delete(request.requestId);
          reject(new Error('approval request withdrawn'));
        }, { once: true });
      });
    },
  });
  const inbox: ApprovalInbox = {
    pending: (sessionId) => [...waiting.values()].filter((entry) => entry.request.sessionId === sessionId).map((entry) => entry.request),
    respond(sessionId, requestId, response) {
      const entry = waiting.get(requestId);
      if (entry === undefined || entry.request.sessionId !== sessionId) return false;
      waiting.delete(requestId);
      entry.resolve(response);
      return true;
    },
  };
  return { inbox, approverFor };
};

/** Approver whose decisions come from the policy or from clients through the ApprovalInbox. */
export const createClientApprovals = (config: ApprovalClientConfig): { approver: Approver; inbox: ApprovalInbox } => {
  const hub = createApprovalHub();
  return { approver: hub.approverFor(config), inbox: hub.inbox };
};

const readToolList = (config: Record<string, unknown>, key: string): string[] => {
  const value = config[key] ?? [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || item === '')) {
    throw new HarnessError('config_invalid', `${PLUGIN}: "${key}" must be a list of tool names`);
  }
  return [...new Set(value as string[])];
};

/** `autoAllow` ("read-only" | "none") is the earlier name for `mode`. */
const readMode = (config: Record<string, unknown>): ApprovalMode => {
  const legacy = config.autoAllow === 'none' ? 'ask' : config.autoAllow;
  const mode = config.mode ?? legacy ?? 'read-only';
  if (typeof mode !== 'string' || !(APPROVAL_MODES as readonly string[]).includes(mode)) {
    throw new HarnessError('config_invalid', `${PLUGIN}: "mode" must be one of ${APPROVAL_MODES.join(', ')}`);
  }
  return mode as ApprovalMode;
};

const readBool = (config: Record<string, unknown>, key: string): boolean | undefined => {
  const value = config[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') throw new HarnessError('config_invalid', `${PLUGIN}: "${key}" must be a boolean`);
  return value;
};

const readChoice = <T extends string>(config: Record<string, unknown>, key: string, choices: readonly T[]): T | undefined => {
  const value = config[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !choices.includes(value as T)) {
    throw new HarnessError('config_invalid', `${PLUGIN}: "${key}" must be one of ${choices.join(', ')}`);
  }
  return value as T;
};

export const resolveApprovalConfig = (raw: unknown): ApprovalClientConfig => {
  const config = configObject(PLUGIN, raw);
  const sandbox = readChoice(config, 'sandbox', ['on', 'off'] as const);
  const fsScope = readChoice(config, 'fsScope', ['workspace', 'full'] as const);
  return {
    mode: readMode(config),
    allowTools: readToolList(config, 'allowTools'),
    denyTools: readToolList(config, 'denyTools'),
    allowCriticalRemoval: readBool(config, 'allowCriticalRemoval') ?? false,
    ...(sandbox === undefined ? {} : { sandbox }),
    ...(fsScope === undefined ? {} : { fsScope }),
  };
};

export const approvalClient = definePlugin<ApprovalClientConfig>({
  name: PLUGIN,
  provides: ['approver', 'approvalInbox', 'approvalHub'],
  resolveConfig: resolveApprovalConfig,
  apply(ctx, config) {
    const hub = createApprovalHub();
    ctx.provide('approvalHub', hub);
    ctx.provide('approver', hub.approverFor(config));
    ctx.provide('approvalInbox', hub.inbox);
  },
});
