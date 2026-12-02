import type { CommandDefinition, CommandResult, MenuItem, ModelChoice } from '@unagent/contracts';

const USAGE = 'usage: /model [<name> | #<provider>]';
const TAB = '#';
const NONE = 'no models are configured; add a [providers.<name>] table to settings.toml';

const print = (text: string): CommandResult => ({ actions: [{ type: 'print', text }] });

/** "128k" / "1M", so a long list stays readable. */
const window = (tokens: number): string => (tokens >= 1_000_000 ? `${Math.round(tokens / 100_000) / 10}M` : `${Math.round(tokens / 1_000)}k`);

/** What the endpoint said, in one dim line after the name: window, output limit, inputs, effort ladder. */
const summary = (choice: ModelChoice): string => {
  const info = choice.info;
  const parts = [window(choice.contextWindow)];
  if (info?.maxOutputTokens !== undefined) parts.push(`out ${window(info.maxOutputTokens)}`);
  if (info?.inputModalities !== undefined && info.inputModalities.length > 0) parts.push(info.inputModalities.join('/'));
  if (info?.effortLevels !== undefined && info.effortLevels.length > 0) parts.push(info.effortLevels.join('/'));
  return parts.join(' · ');
};

/** Everything known about a model, shown under the list while it is selected. */
const preview = (choice: ModelChoice): string[] => {
  const info = choice.info;
  const rows = choice.description === '' ? [] : [choice.description];
  if (info?.displayName !== undefined) rows.push(`name: ${info.displayName}`);
  if (info?.ownedBy !== undefined) rows.push(`from: ${info.ownedBy} (${choice.provider})`);
  else rows.push(`provider: ${choice.provider}`);
  if (info?.id !== undefined) rows.push(`id: ${info.id}`);
  rows.push(`context window: ${window(choice.contextWindow)}`);
  if (info?.maxOutputTokens !== undefined) rows.push(`max output: ${window(info.maxOutputTokens)}`);
  return rows;
};

const item = (choice: ModelChoice, current: string): MenuItem => ({
  label: `${choice.name}${choice.name === current ? '  ✓' : ''}`,
  detail: summary(choice),
  preview: preview(choice),
  command: `model ${choice.name}`,
});

/** Provider names in the order the directory lists them, so the tabs follow the settings file. */
const providersOf = (models: readonly ModelChoice[]): string[] => [...new Set(models.map((choice) => choice.provider))];

const tabbed = (models: readonly ModelChoice[], current: string, provider: string): CommandResult => {
  const providers = providersOf(models);
  const here = models.filter((choice) => choice.provider === provider);
  return {
    actions: [{
      type: 'menu',
      menu: {
        title: `Models · now ${current}`,
        ...(providers.length < 2 ? {} : { tabs: providers.map((name) => ({ label: name, command: `model ${TAB}${name}`, active: name === provider })) }),
        lines: [`${here.length} model${here.length === 1 ? '' : 's'} on ${provider} · Enter switches · type to filter`],
        items: here.map((choice) => item(choice, current)),
        empty: NONE,
      },
    }],
  };
};

/** `/model`: the models of one provider, one tab each; choosing one runs `/model <name>`. */
export const modelCommand: CommandDefinition = {
  name: 'model',
  description: 'List the models this session may run, or switch to one',
  argumentHint: '[name]',
  async run(ctx) {
    const models = ctx.session.models();
    const current = ctx.session.model();
    const words = ctx.args.split(/\s+/).filter((word) => word !== '');
    const [first, extra] = words;
    const currentProvider = models.find((choice) => choice.name === current)?.provider;
    if (first === undefined) {
      if (models.length === 0) return print(NONE);
      return tabbed(models, current, currentProvider ?? (providersOf(models)[0] as string));
    }
    if (extra !== undefined) return print(USAGE);
    if (first.startsWith(TAB)) {
      const provider = first.slice(TAB.length);
      if (!providersOf(models).includes(provider)) return print(`there is no provider named "${provider}"; available: ${providersOf(models).join(', ')}`);
      return tabbed(models, current, provider);
    }
    const chosen = models.find((choice) => choice.name === first);
    if (chosen === undefined) {
      const known = models.map((choice) => choice.name).join(', ');
      return print(`there is no model named "${first}"${known === '' ? `; ${NONE}` : `; available: ${known}`}`);
    }
    if (first === current) return print(`already running ${first} (${window(chosen.contextWindow)})`);
    const when = await ctx.session.setModel(first);
    return print(`model: ${first} (${window(chosen.contextWindow)}) · ${when === 'now' ? 'switched' : 'switches at the next turn'}`);
  },
};
