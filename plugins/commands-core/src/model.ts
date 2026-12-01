import type { CommandDefinition, CommandResult, ModelChoice } from '@unagent/contracts';

const USAGE = 'usage: /model [<name>]';

const print = (text: string): CommandResult => ({ actions: [{ type: 'print', text }] });

/** "128k" / "1M", so a long list stays readable. */
const window = (tokens: number): string => (tokens >= 1_000_000 ? `${Math.round(tokens / 100_000) / 10}M` : `${Math.round(tokens / 1_000)}k`);

const NONE = 'no models are configured; add [models.<name>] tables to settings.toml';

const label = (choice: ModelChoice, current: string): string => `${choice.name}${choice.name === current ? '  ✓' : ''}`;

/** A list of the models, choosing one runs `/model <name>`; each shows what it is for. */
const list = (models: readonly ModelChoice[], current: string): CommandResult => ({
  actions: [{
    type: 'menu',
    menu: {
      title: `Models · now ${current}`,
      lines: [`context window ${window(models.find((choice) => choice.name === current)?.contextWindow ?? 0)} · Enter switches`],
      items: models.map((choice) => ({
        label: label(choice, current),
        detail: window(choice.contextWindow),
        ...(choice.description === '' ? {} : { preview: [choice.description] }),
        command: `model ${choice.name}`,
      })),
      empty: NONE,
    },
  }],
});

/** `/model`: show the models this session may run, or switch to one by name. */
export const modelCommand: CommandDefinition = {
  name: 'model',
  description: 'List the models this session may run, or switch to one',
  argumentHint: '[name]',
  async run(ctx) {
    const models = ctx.session.models();
    const current = ctx.session.model();
    const words = ctx.args.split(/\s+/).filter((word) => word !== '');
    const [name, extra] = words;
    if (name === undefined) {
      if (models.length === 0) return print(NONE);
      return list(models, current);
    }
    if (extra !== undefined) return print(USAGE);
    const chosen = models.find((choice) => choice.name === name);
    if (chosen === undefined) {
      const known = models.map((choice) => choice.name).join(', ');
      return print(`there is no model named "${name}"${known === '' ? `; ${NONE}` : `; available: ${known}`}`);
    }
    if (name === current) return print(`already running ${name} (${window(chosen.contextWindow)})`);
    const when = await ctx.session.setModel(name);
    return print(`model: ${name} (${window(chosen.contextWindow)}) · ${when === 'now' ? 'switched' : 'switches at the next turn'}`);
  },
};
