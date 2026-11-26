import type { CommandDefinition, CommandResult } from '@unagent/contracts';

const print = (text: string): CommandResult => ({ actions: [{ type: 'print', text }] });

const describe = (on: boolean): string => (on
  ? 'workflow mode: on — the agent orchestrates agents and tools with run_script; agents it starts work the same way'
  : 'workflow mode: off');

/** Shows or switches workflow mode for this session; logged, so it survives resume. */
export const workflowCommand: CommandDefinition = {
  name: 'workflow',
  description: 'Show or switch workflow mode: orchestrate agents and tools with run_script (on, off)',
  argumentHint: '[on|off]',
  async run(ctx) {
    const arg = ctx.args.trim();
    if (arg === '') return print(describe(ctx.session.workflowMode()));
    if (arg !== 'on' && arg !== 'off') return print('usage: /workflow [on | off]');
    await ctx.session.setWorkflowMode(arg === 'on');
    return print(describe(arg === 'on'));
  },
};
