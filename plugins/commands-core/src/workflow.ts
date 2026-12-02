import type { CommandDefinition } from '@unagent/contracts';

/**
 * `/workflow <prompt>` sends the prompt as a workflow task: the turn that
 * takes it orchestrates agents and tools with run_script, and agents it
 * starts work the same way. Like invoking a skill, it applies to that one
 * prompt; nothing stays switched on.
 */
export const workflowCommand: CommandDefinition = {
  name: 'workflow',
  description: 'Run a prompt as a workflow: orchestrate agents and tools with run_script',
  argumentHint: '<prompt>',
  selection: 'insert',
  async run(ctx) {
    if (ctx.args === '') return { actions: [{ type: 'print', text: 'usage: /workflow <prompt>' }] };
    await ctx.session.submit(ctx.args, 'workflow');
    return { actions: [] };
  },
};
