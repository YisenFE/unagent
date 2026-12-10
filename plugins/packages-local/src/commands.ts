import type { CommandDefinition, CommandRegistry, Disposer } from '@unagent/contracts';
import type { PackageManager } from './manager.ts';
import type { PackageCommand, Skill } from './scan.ts';

/** `$ARGUMENTS` takes everything typed after the command, `$1`..`$9` single words; without them the arguments are appended. */
export const fillTemplate = (body: string, args: string): string => {
  const words = args.split(/\s+/).filter((word) => word !== '');
  const filled = body.replace(/\$ARGUMENTS/g, args).replace(/\$([1-9])/g, (_match, digit: string) => words[Number(digit) - 1] ?? '');
  return filled !== body || args === '' ? filled.trim() : `${body.trim()}\n\nARGUMENTS: ${args}`;
};

const fromCommand = (command: PackageCommand): CommandDefinition => ({
  name: command.id,
  description: command.description === '' ? `Run ${command.id}` : command.description,
  ...(command.argumentHint === undefined ? {} : { argumentHint: command.argumentHint }),
  // A package command is a prompt template: selecting it should let the user add arguments first.
  selection: 'insert',
  async run(ctx) {
    await ctx.session.submit(fillTemplate(command.body, ctx.args));
    return { actions: [] };
  },
});

/** A skill as a slash command: a short prompt that asks the model to load it with the skill tool, so the transcript stays readable. */
export const skillCommandDefinition = (skill: Skill): CommandDefinition => ({
  name: skill.id,
  description: skill.description === '' ? `Use the ${skill.id} skill` : skill.description.slice(0, 200),
  argumentHint: '[task]',
  selection: 'insert',
  async run(ctx) {
    await ctx.session.submit(`Use the ${skill.id} skill (load it with the skill tool first).${ctx.args === '' ? '' : `\n\nTask: ${ctx.args}`}`);
    return { actions: [] };
  },
});

/**
 * Keeps the registry in step with enabled packages: on every change the
 * previous registrations are disposed and the current ones added. A name
 * that collides with another command is skipped and reported.
 */
export const syncCommands = (manager: PackageManager, registry: CommandRegistry): { sync: () => Promise<void>; dispose: () => void } => {
  let registered: Disposer[] = [];
  const dispose = (): void => {
    for (const undo of registered) void undo();
    registered = [];
  };
  const sync = async (): Promise<void> => {
    const enabled = await manager.enabled();
    dispose();
    for (const { record, components } of enabled) {
      for (const definition of [...components.commands.map(fromCommand), ...components.skills.map(skillCommandDefinition)]) {
        try {
          registered.push(registry.register(definition));
        } catch (error) {
          manager.report(record.id, error);
        }
      }
    }
  };
  return { sync, dispose };
};
