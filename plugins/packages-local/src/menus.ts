import type { CommandDefinition, CommandResult, MenuItem, MenuView } from '@unagent/contracts';
import type { PackageRecord } from './installed.ts';
import type { CatalogEntry, PackageManager } from './manager.ts';
import type { Components } from './scan.ts';

type Tab = 'discover' | 'installed' | 'marketplaces' | 'errors';
const TABS: readonly [Tab, string, string][] = [
  ['discover', 'Discover', 'plugin'], ['installed', 'Installed', 'plugin installed'],
  ['marketplaces', 'Marketplaces', 'plugin marketplaces'], ['errors', 'Errors', 'plugin errors'],
];

const menu = (view: MenuView): CommandResult => ({ actions: [{ type: 'menu', menu: view }] });
const tabs = (active: Tab): MenuView['tabs'] => TABS.map(([key, label, command]) => ({ label, command, active: key === active }));
const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const sourceText = (entry: CatalogEntry): string => {
  const { source } = entry;
  if (source.source === 'path') return `in the marketplace at ${source.path}`;
  if (source.source === 'unsupported') return `${source.kind} source (not supported)`;
  const where = source.source === 'github' ? `github.com/${source.repo}` : source.source === 'git-subdir' ? `${source.url} (${source.path})` : source.url;
  return `${where}${source.sha === undefined ? (source.ref === undefined ? '' : ` at ${source.ref}`) : ` pinned to ${source.sha.slice(0, 12)}`}`;
};

const clip = (text: string, max: number): string => (text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`);

/** One line per skill, command and MCP server, each with what it is for. */
const componentLines = (components: Components): string[] => [
  'What it adds:',
  ...components.skills.map((skill) => `• skill ${skill.id}${skill.description === '' ? '' : ` — ${clip(skill.description, 240)}`}`),
  ...components.commands.map((command) => `• /${command.id}${command.argumentHint === undefined ? '' : ` ${command.argumentHint}`}${command.description === '' ? '' : ` — ${clip(command.description, 160)}`}`),
  ...components.mcpServers.map((server) => `• mcp ${server.name} — ${server.config.type === 'stdio' ? `local: ${server.config.command}` : `remote: ${server.config.url}`}`),
  ...(components.skills.length + components.commands.length + components.mcpServers.length === 0 ? ['• nothing this client loads yet'] : []),
  ...components.mcpIssues.map((issue) => `• mcp ${issue.server === '' ? '.mcp.json' : issue.server} not loaded — ${issue.message}`),
  ...(components.unsupported.length === 0 ? [] : [`Not loaded here: ${components.unsupported.join(', ')}`]),
];

/** Category, version and author on one line, when the marketplace gives them. */
const metaLine = (entry: CatalogEntry): string =>
  [entry.category, entry.version === undefined ? undefined : `v${entry.version}`, entry.author === undefined ? undefined : `by ${entry.author}`].filter((part) => part !== undefined).join(' · ');

const status = (entry: CatalogEntry): string => (entry.installed === undefined ? '' : entry.installed.enabled ? '  ✓ installed' : '  ◌ disabled');

/** What the list shows under itself for the selected package. */
const previewOf = (entry: CatalogEntry): string[] => [
  entry.description === '' ? '(no description)' : entry.description,
  ...(metaLine(entry) === '' ? [] : [metaLine(entry)]),
  `from ${entry.marketplace}${entry.source.source === 'unsupported' ? ' · cannot be installed here' : ''} · Enter for details`,
];

const detailLines = (entry: CatalogEntry | undefined, record: PackageRecord | undefined, components: Components | null): string[] => [
  ...(entry?.description === undefined || entry.description === '' ? [] : [entry.description]),
  ...(entry === undefined || metaLine(entry) === '' ? [] : [metaLine(entry)]),
  '',
  ...(components?.readme === undefined ? [] : [clip(components.readme, 700), '']),
  ...(components === null ? ['What it adds: listed after install (it is fetched from git)'] : componentLines(components)),
  '',
  ...(entry === undefined ? [] : [`Source: ${sourceText(entry)}${entry.homepage === undefined ? '' : ` · ${entry.homepage}`}`]),
  record === undefined ? 'Not installed' : `Installed at ${record.commit.slice(0, 12)} · ${record.enabled ? 'enabled' : 'disabled'}`,
];

const detailItems = (id: string, entry: CatalogEntry | undefined, record: PackageRecord | undefined): MenuItem[] => {
  if (record === undefined) return [{ label: 'Install', command: `plugin install ${id}` }];
  return [
    { label: record.enabled ? 'Disable' : 'Enable', command: `plugin ${record.enabled ? 'disable' : 'enable'} ${id}` },
    ...(entry === undefined ? [] : [{ label: 'Update (install the marketplace\'s current version)', command: `plugin install ${id}` }]),
    { label: 'Uninstall', command: `plugin uninstall ${id}` },
  ];
};

/** The tab views; `note` is a line above the list, e.g. what the last action did. */
class Views {
  private readonly manager: PackageManager;

  constructor(manager: PackageManager) {
    this.manager = manager;
  }

  async discover(note?: string): Promise<CommandResult> {
    const catalog = await this.manager.catalog();
    const items: MenuItem[] = catalog.map((entry) => ({
      label: `${entry.name}${status(entry)}`,
      detail: entry.category ?? entry.marketplace,
      preview: previewOf(entry),
      command: `plugin details ${entry.id}`,
    }));
    return menu({
      title: 'Plugins', tabs: tabs('discover'), items, ...(note === undefined ? {} : { lines: [note] }),
      empty: (await this.manager.marketplaces()).length === 0 ? 'No marketplaces yet. Add one with: /plugin marketplace add <owner/repo | git URL | path>' : 'No packages match',
    });
  }

  async installed(note?: string): Promise<CommandResult> {
    const catalog = await this.manager.catalog();
    const items = (await this.manager.packages()).map((record) => {
      const entry = catalog.find((item) => item.id === record.id);
      return {
        label: `${record.name}${record.enabled ? '' : '  ◌ disabled'}`,
        detail: `${record.marketplace} · ${record.commit.slice(0, 12)}`,
        ...(entry === undefined ? {} : { preview: previewOf(entry) }),
        command: `plugin details ${record.id}`,
      };
    });
    return menu({ title: 'Plugins', tabs: tabs('installed'), items, empty: 'Nothing installed yet', ...(note === undefined ? {} : { lines: [note] }) });
  }

  async marketplaces(note?: string): Promise<CommandResult> {
    const items = (await this.manager.marketplaces()).map((record) => ({
      label: record.name,
      detail: `${record.source.kind === 'git' ? record.source.url : record.source.path} · ${record.commit.slice(0, 12)} · ${record.updatedAt.slice(0, 10)}`,
      command: `plugin marketplace ${record.name}`,
    }));
    const lines = [...(note === undefined ? [] : [note]), 'Add one with: /plugin marketplace add <owner/repo | git URL | absolute path>'];
    return menu({ title: 'Plugins', tabs: tabs('marketplaces'), lines, items, empty: 'No marketplaces yet' });
  }

  errors(): CommandResult {
    const items = this.manager.errors.map((error) => ({ label: `${error.at.slice(11, 19)} ${error.id}`, detail: error.message }));
    return menu({ title: 'Plugins', tabs: tabs('errors'), items, empty: 'No errors' });
  }

  async details(id: string, note?: string): Promise<CommandResult> {
    const entry = await this.manager.entry(id);
    const record = entry?.installed ?? (await this.manager.packages()).find((item) => item.id === id);
    if (entry === undefined && record === undefined) return this.discover(`✗ no package "${id}"`);
    const components = record !== undefined ? await this.manager.components(record).catch(() => null) : entry === undefined ? null : await this.manager.preview(entry);
    const lines = [...(note === undefined ? [] : [note]), ...detailLines(entry, record, components)];
    const back = record === undefined ? 'plugin' : 'plugin installed';
    return menu({ title: entry?.name ?? record?.name ?? id, lines, items: [...detailItems(id, entry, record), { label: 'Back', command: back }], back });
  }

  async marketplace(name: string): Promise<CommandResult> {
    const record = (await this.manager.marketplaces()).find((item) => item.name === name);
    if (record === undefined) return this.marketplaces(`✗ no marketplace "${name}"`);
    const count = (await this.manager.catalog()).filter((entry) => entry.marketplace === name).length;
    return menu({
      title: name, back: 'plugin marketplaces',
      lines: [`${record.source.kind === 'git' ? record.source.url : record.source.path}`, `${count} packages · at ${record.commit.slice(0, 12)}`],
      items: [
        { label: 'Update listing', command: `plugin marketplace update ${name}` },
        { label: 'Remove (uninstalls its packages)', command: `plugin marketplace remove ${name}` },
        { label: 'Back', command: 'plugin marketplaces' },
      ],
    });
  }
}

/** `/plugin marketplace add|update|remove|<name>`. */
const marketplaceAction = async (views: Views, manager: PackageManager, words: string[]): Promise<CommandResult> => {
  const [verb = '', ...rest] = words;
  const arg = rest.join(' ');
  if (verb === '' || verb === 'list') return views.marketplaces();
  if (verb === 'add') {
    if (arg === '') return views.marketplaces('✗ usage: /plugin marketplace add <owner/repo | git URL | absolute path>');
    if (/^\.\.?\//.test(arg)) return views.marketplaces('✗ use an absolute path (or ~/...) for a local marketplace');
    const record = await manager.addMarketplace(arg, '/');
    const count = (await manager.catalog()).filter((entry) => entry.marketplace === record.name).length;
    return views.discover(`✓ Added ${record.name} (${count} packages)`);
  }
  if (verb === 'update') {
    const record = await manager.updateMarketplace(arg);
    return views.marketplaces(`✓ Updated ${record.name} to ${record.commit.slice(0, 12)}`);
  }
  if (verb === 'remove') {
    const removed = await manager.removeMarketplace(arg);
    return views.marketplaces(`✓ Removed ${arg}${removed.length === 0 ? '' : `; uninstalled ${removed.join(', ')}`}`);
  }
  return views.marketplace(verb);
};

/** One `/plugin ...` line: a tab, a package's details, or an action that returns the next view. */
const dispatch = async (views: Views, manager: PackageManager, words: string[]): Promise<CommandResult> => {
  const [verb = '', id = ''] = words;
  const tab: Record<string, () => Promise<CommandResult> | CommandResult> = {
    '': () => views.discover(), discover: () => views.discover(), installed: () => views.installed(),
    marketplaces: () => views.marketplaces(), errors: () => views.errors(), details: () => views.details(id),
    marketplace: () => marketplaceAction(views, manager, words.slice(1)), market: () => marketplaceAction(views, manager, words.slice(1)),
  };
  const view = Object.hasOwn(tab, verb) ? tab[verb] : undefined;
  if (view !== undefined) return view();
  return packageAction(views, manager, verb, id);
};

/** install, uninstall, enable, disable. */
const packageAction = async (views: Views, manager: PackageManager, verb: string, id: string): Promise<CommandResult> => {
  if (verb === 'install') {
    await manager.install(id);
    return views.details(id, '✓ Installed; its skills and commands work now');
  }
  if (verb === 'uninstall') {
    await manager.uninstall(id);
    return views.installed(`✓ Uninstalled ${id}`);
  }
  if (verb === 'enable' || verb === 'disable') {
    await manager.setEnabled(id, verb === 'enable');
    return views.details(id, `✓ ${verb === 'enable' ? 'Enabled' : 'Disabled'}`);
  }
  return views.discover('✗ usage: /plugin [installed | marketplaces | errors | install <name@marketplace> | marketplace add <source>]');
};

/** `/plugin`: find, install, enable and remove packages from marketplaces, in one panel. */
export const createPluginCommand = (manager: PackageManager): CommandDefinition => {
  const views = new Views(manager);
  return {
    name: 'plugin',
    aliases: ['plugins'],
    description: 'Find, install and manage plugin packages (skills, commands) from marketplaces',
    argumentHint: '[installed | marketplaces | install <name@marketplace> | marketplace add <source>]',
    selection: 'run',
    async run(ctx) {
      const words = ctx.args.split(/\s+/).filter((word) => word !== '');
      try {
        return await dispatch(views, manager, words);
      } catch (error) {
        const id = words[1] ?? '';
        return words[0] === 'install' || words[0] === 'enable' || words[0] === 'disable' ? views.details(id, `✗ ${message(error)}`) : views.discover(`✗ ${message(error)}`);
      }
    },
  };
};
