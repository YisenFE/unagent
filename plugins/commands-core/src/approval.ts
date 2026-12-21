import type { CommandContext, CommandDefinition, CommandResult, SessionApprovalMode, SessionApprovalPolicy } from '@unagent/contracts';

const MODES: readonly SessionApprovalMode[] = ['ask', 'read-only', 'allow-all'];
const USAGE = 'usage: /approval [ask | read-only | allow-all | allow <tool> | deny <tool> | sandbox <on|off> | fs <workspace|full> | reset]';

const print = (text: string): CommandResult => ({ actions: [{ type: 'print', text }] });

const describe = (policy: SessionApprovalPolicy | null): string => {
  if (policy === null) return 'approval for this session: profile default (no override)';
  const parts = [
    `mode ${policy.mode ?? 'profile default'}`,
    policy.allowTools.length > 0 ? `allow ${policy.allowTools.join(', ')}` : '',
    policy.denyTools.length > 0 ? `deny ${policy.denyTools.join(', ')}` : '',
    policy.sandbox !== undefined ? `sandbox ${policy.sandbox}` : '',
    policy.fsScope !== undefined ? `fs ${policy.fsScope}` : '',
  ].filter((part) => part !== '');
  return `approval for this session: ${parts.join('; ')}`;
};

const base = (ctx: CommandContext): SessionApprovalPolicy => ctx.session.approvalPolicy() ?? { allowTools: [], denyTools: [] };

const toolListPolicy = (
  current: SessionApprovalPolicy, verb: string, tool: string | undefined, extra: string | undefined,
): SessionApprovalPolicy | string => {
  if (tool === undefined || extra !== undefined) return USAGE;
  const allowTools = current.allowTools.filter((name) => name !== tool);
  const denyTools = current.denyTools.filter((name) => name !== tool);
  return verb === 'allow'
    ? { ...current, allowTools: [...allowTools, tool], denyTools }
    : { ...current, allowTools, denyTools: [...denyTools, tool] };
};

const choicePolicy = (
  current: SessionApprovalPolicy,
  field: 'sandbox' | 'fsScope',
  tool: string | undefined,
  extra: string | undefined,
  choices: readonly string[],
): SessionApprovalPolicy | string => {
  if (tool === undefined || extra !== undefined || !choices.includes(tool)) return USAGE;
  return field === 'sandbox'
    ? { ...current, sandbox: tool as 'on' | 'off' }
    : { ...current, fsScope: tool as 'workspace' | 'full' };
};

/** The override after applying one argument, or an error message. */
const nextPolicy = (current: SessionApprovalPolicy, words: string[]): SessionApprovalPolicy | null | string => {
  const [verb, tool, extra] = words;
  if (verb === 'reset' && tool === undefined) return null;
  if (MODES.includes(verb as SessionApprovalMode) && tool === undefined) {
    return { ...current, mode: verb as SessionApprovalMode };
  }
  if (verb === 'allow' || verb === 'deny') return toolListPolicy(current, verb, tool, extra);
  if (verb === 'sandbox') return choicePolicy(current, 'sandbox', tool, extra, ['on', 'off']);
  if (verb === 'fs') return choicePolicy(current, 'fsScope', tool, extra, ['workspace', 'full']);
  return USAGE;
};

/** Shows or changes this session's approval override; changes are logged and survive resume. */
export const approvalCommand: CommandDefinition = {
  name: 'approval',
  description: 'Show or change approval for this session (ask, read-only, allow-all, allow/deny <tool>, sandbox on|off, fs workspace|full, reset)',
  argumentHint: '[mode|allow|deny|reset]',
  selection: 'run',
  async run(ctx) {
    const words = ctx.args.split(/\s+/).filter((word) => word !== '');
    if (words.length === 0) return print(describe(ctx.session.approvalPolicy()));
    const next = nextPolicy(base(ctx), words);
    if (typeof next === 'string') return print(next);
    await ctx.session.setApprovalPolicy(next);
    return print(describe(next));
  },
};
