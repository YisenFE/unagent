import { modelChoiceLabel, modelNameFor, type CommandContext, type CommandDefinition, type CommandResult, type MenuItem, type ModelChoice } from '@unagent/contracts';

const DEFAULT_EFFORT = '--default';
const USAGE = `usage: /model [<name> [<effort>]]`;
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
const preview = (choice: ModelChoice, current: string | null | undefined): string[] => {
  const info = choice.info;
  const rows = choice.description === '' ? [] : [choice.description];
  if (info?.displayName !== undefined) rows.push(`name: ${info.displayName}`);
  if (info?.ownedBy !== undefined) rows.push(`from: ${info.ownedBy} (${choice.provider})`);
  else rows.push(`provider: ${choice.provider}`);
  if (info?.id !== undefined) rows.push(`id: ${info.id}`);
  rows.push(`context window: ${window(choice.contextWindow)}`);
  if (info?.maxOutputTokens !== undefined) rows.push(`max output: ${window(info.maxOutputTokens)}`);
  if (info?.effortLevels !== undefined && info.effortLevels.length > 0) {
    rows.push(`effort levels: ${info.effortLevels.join('/')}`);
    if (current !== undefined) rows.push(`current effort: ${current ?? 'default'}`);
  }
  return rows;
};

const item = (choice: ModelChoice, current: string, effort: string | null | undefined): MenuItem => ({
  label: `${modelChoiceLabel(choice)}${choice.name === current ? '  ✓' : ''}`,
  detail: summary(choice),
  preview: preview(choice, choice.name === current ? effort : undefined),
  command: `model ${choice.name}`,
});

/** Provider names in the order the directory lists them, so the tabs follow the settings file. */
const providersOf = (models: readonly ModelChoice[]): string[] => [...new Set(models.map((choice) => choice.provider))];

const tabbed = (models: readonly ModelChoice[], current: string, provider: string, effort: string | null | undefined): CommandResult => {
  const providers = providersOf(models);
  const here = models.filter((choice) => choice.provider === provider);
  return {
    actions: [{
      type: 'menu',
      menu: {
        title: `Models · now ${current}`,
        highlight: current,
        ...(providers.length < 2 ? {} : { tabs: providers.map((name) => ({ label: name, command: `model ${TAB}${name}`, active: name === provider })) }),
        lines: [`${here.length} model${here.length === 1 ? '' : 's'} on ${provider} · Enter switches · type to filter`],
        items: here.map((choice) => item(choice, current, effort)),
        empty: NONE,
      },
    }],
  };
};

const levelsOf = (choice: ModelChoice): readonly string[] => choice.info?.effortLevels ?? [];

/** Second step after choosing a model that declares an effort ladder. */
const effortMenu = (choice: ModelChoice, current: string | null | undefined): CommandResult => {
  const currentLabel = current ?? 'default';
  const items: MenuItem[] = [
    {
      label: 'default',
      detail: current === undefined || current === null ? 'current' : '',
      preview: ["Use this model entry's configured effort, or the provider default when none is set."],
      command: `model ${choice.name} ${DEFAULT_EFFORT}`,
    },
    ...levelsOf(choice).map((level) => ({
      label: level,
      detail: level === current ? 'current' : '',
      preview: [`Send "${level}" as this model's thinking effort.`],
      command: `model ${choice.name} ${level}`,
    })),
  ];
  return {
    actions: [{
      type: 'menu',
      menu: {
        title: `Thinking effort · ${modelChoiceLabel(choice)} · ${currentLabel}`,
        highlight: currentLabel,
        lines: [`Levels come from the model endpoint (or the provider plugin). The field sent is provider-specific.`],
        items,
        back: 'model',
      },
    }],
  };
};

/** Applies a model/effort choice and reports what changed. */
const switchTo = async (ctx: CommandContext, choice: ModelChoice, effort: string | null | undefined): Promise<CommandResult> => {
  const currentModel = ctx.session.model();
  const currentEffort = ctx.session.reasoningEffort();
  const label = modelChoiceLabel(choice);
  if (choice.name === currentModel && (effort ?? null) === (currentEffort ?? null)) {
    const suffix = effort === undefined ? '' : ` with effort ${effort ?? 'default'}`;
    return print(`already running ${label}${suffix} (${window(choice.contextWindow)})`);
  }
  const when = await ctx.session.setModel(choice.name, effort);
  const effortLabel = effort === undefined ? '' : ` · effort: ${effort ?? 'default'}`;
  return print(`model: ${label} (${window(choice.contextWindow)})${effortLabel} · ${when === 'now' ? 'switched' : 'switches at the next turn'}`);
};

const initialList = (models: readonly ModelChoice[], current: string, effort: string | null | undefined): CommandResult => {
  if (models.length === 0) return print(NONE);
  const provider = models.find((choice) => choice.name === current)?.provider ?? (providersOf(models)[0] as string);
  return tabbed(models, current, provider, effort);
};

const providerTab = (models: readonly ModelChoice[], current: string, effort: string | null | undefined, first: string): CommandResult => {
  const provider = first.slice(TAB.length);
  if (!providersOf(models).includes(provider)) return print(`there is no provider named "${provider}"; available: ${providersOf(models).join(', ')}`);
  return tabbed(models, current, provider, effort);
};

const findModelChoice = (models: readonly ModelChoice[], query: string): { choice?: ModelChoice; ambiguous?: ModelChoice[] } => {
  const exact = models.find((choice) => choice.name === query);
  if (exact !== undefined) return { choice: exact };
  const matches = models.filter((choice) => choice.info?.id === query
    || (choice.info?.id !== undefined && modelNameFor(choice.info.id) === query));
  if (matches.length === 1) return { choice: matches[0] };
  if (matches.length > 1) return { ambiguous: matches };
  return {};
};

const notFound = (models: readonly ModelChoice[], name: string): CommandResult => {
  const known = models.map(modelChoiceLabel).join(', ');
  return print(`there is no model named "${name}"${known === '' ? `; ${NONE}` : `; available: ${known}`}`);
};

/** Resolves the optional effort argument and switches; a ladder-bearing model without one asks first. */
const chooseModel = async (ctx: CommandContext, chosen: ModelChoice, effortArg: string | undefined): Promise<CommandResult> => {
  const levels = levelsOf(chosen);
  if (effortArg === undefined) return levels.length > 0 ? effortMenu(chosen, ctx.session.reasoningEffort()) : switchTo(ctx, chosen, undefined);
  if (effortArg !== DEFAULT_EFFORT && levels.length > 0 && !levels.includes(effortArg)) {
    return print(`"${effortArg}" is not an effort level for ${chosen.name}; available: ${levels.join(', ')}`);
  }
  return switchTo(ctx, chosen, effortArg === DEFAULT_EFFORT ? null : effortArg);
};

/** `/model`: the models of one provider, one tab each; choosing one may then ask for its effort. */
export const modelCommand: CommandDefinition = {
  name: 'model',
  description: 'List the models this session may run, or switch to one and pick its thinking effort',
  argumentHint: '[name] [effort]',
  selection: 'run',
  async run(ctx) {
    const models = ctx.session.models();
    const current = ctx.session.model();
    const effort = ctx.session.reasoningEffort();
    const [first, second, extra] = ctx.args.split(/\s+/).filter((word) => word !== '');
    if (first === undefined) {
      await ctx.session.refreshModels();
      return initialList(ctx.session.models(), current, effort);
    }
    if (extra !== undefined) return print(USAGE);
    if (first.startsWith(TAB)) return providerTab(models, current, effort, first);
    const found = findModelChoice(models, first);
    if (found.ambiguous !== undefined) {
      const choices = found.ambiguous.map(modelChoiceLabel).join(', ');
      return print(`model "${first}" is ambiguous across providers; use the provider-qualified key: ${choices}`);
    }
    return found.choice === undefined ? notFound(models, first) : chooseModel(ctx, found.choice, second);
  },
};
