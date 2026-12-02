import type { CommandDefinition, CommandResult } from '@unagent/contracts';

const print = (text: string): CommandResult => ({ actions: [{ type: 'print', text }] });

/**
 * `/code` toggles the PTC presentation: data-plane tool schemas are hidden and
 * documented as `run_script` bindings. Sticky for the session and replayed via
 * `presentation/changed`; `/code off` restores native direct schemas.
 */
export const codeCommand: CommandDefinition = {
  name: 'code',
  aliases: ['ptc'],
  description: 'Toggle Code/PTC mode, or use auto task-shape routing',
  argumentHint: '[on|off|auto]',
  selection: 'run',
  async run(ctx) {
    const arg = ctx.args.trim().toLowerCase();
    const current = ctx.session.presentation();
    const next = arg === 'on' || arg === 'code'
      ? 'code'
      : arg === 'auto'
        ? 'auto'
      : arg === 'off' || arg === 'native'
        ? 'native'
        : current === 'code' ? 'native' : 'code';
    await ctx.session.setPresentation(next);
    const message = next === 'code'
      ? 'code mode on · data tools are available as run_script bindings; control tools stay direct'
      : next === 'auto'
        ? 'auto presentation · bounded reads stay native; command/fan-out/ambiguous tasks use run_script'
        : 'code mode off · native direct tool schemas restored';
    return print(message);
  },
};
