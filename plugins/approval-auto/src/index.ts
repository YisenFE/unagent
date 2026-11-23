import { configEnum, configObject, definePlugin } from '@unagent/contracts';

export interface ApprovalAutoConfig {
  /** `allow` is for tests and trusted automation; `read-only` allows only tools annotated readOnly. */
  policy: 'allow' | 'deny' | 'read-only';
}

/** Non-interactive approval policy. */
export const approvalAuto = definePlugin<ApprovalAutoConfig>({
  name: 'approval-auto',
  provides: ['approver'],
  resolveConfig(raw) {
    const config = configObject('approval-auto', raw);
    return { policy: configEnum('approval-auto', config, 'policy', ['allow', 'deny', 'read-only'], 'read-only') };
  },
  apply(ctx, config) {
    const by = `approval-auto:${config.policy}`;
    ctx.provide('approver', {
      describe: () => ({ mode: `auto:${config.policy}`, allowTools: [], denyTools: [] }),
      async request(request) {
        const allow = config.policy === 'allow' || (config.policy === 'read-only' && request.annotations.readOnly === true);
        return { decision: allow ? 'allow' : 'deny', scope: 'once', by };
      },
    });
  },
});
