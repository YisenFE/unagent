import { configEnum, configObject, definePlugin, HarnessError } from '@unagent/contracts';

export interface ApprovalAutoConfig {
  /** `allow` is for tests and trusted automation; `read-only` allows only tools annotated readOnly. */
  policy: 'allow' | 'deny' | 'read-only';
  /** Allow critical-path removal guards without denial; default false (fail-closed). */
  allowCriticalRemoval: boolean;
}

/** Non-interactive approval policy. */
export const approvalAuto = definePlugin<ApprovalAutoConfig>({
  name: 'approval-auto',
  provides: ['approver'],
  resolveConfig(raw) {
    const config = configObject('approval-auto', raw);
    const allowCriticalRemoval = config.allowCriticalRemoval;
    if (allowCriticalRemoval !== undefined && typeof allowCriticalRemoval !== 'boolean') {
      throw new HarnessError('config_invalid', 'approval-auto: "allowCriticalRemoval" must be a boolean');
    }
    return {
      policy: configEnum('approval-auto', config, 'policy', ['allow', 'deny', 'read-only'], 'read-only'),
      allowCriticalRemoval: allowCriticalRemoval === true,
    };
  },
  apply(ctx, config) {
    const by = `approval-auto:${config.policy}`;
    ctx.provide('approver', {
      describe: () => ({ mode: `auto:${config.policy}`, allowTools: [], denyTools: [] }),
      async request(request) {
        // Safety guards fail closed in non-interactive runs unless explicitly disabled.
        if (request.guard !== undefined && !config.allowCriticalRemoval) {
          return { decision: 'deny', scope: 'once', by: 'approval-auto:critical-guard' };
        }
        const allow = config.policy === 'allow' || (config.policy === 'read-only' && request.annotations.readOnly === true);
        return { decision: allow ? 'allow' : 'deny', scope: 'once', by };
      },
    });
  },
});
