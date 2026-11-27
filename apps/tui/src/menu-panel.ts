import type { ClientAction, CommandResult, MenuItem, MenuView } from '@unagent/contracts';
import type { Style } from './style.ts';
import { sanitize, truncate } from './text.ts';

/** Item rows shown at once; more scroll into view. */
const WINDOW = 10;

export type PanelKey = 'up' | 'down' | 'enter' | 'escape' | 'back' | 'tab' | 'backspace';

/** What a key did: run a command line (no slash), close the panel, or just redraw. */
export type PanelOutcome = { type: 'run'; command: string } | { type: 'close' } | { type: 'redraw' };

/**
 * An interactive list a command returned (ClientAction "menu"). The panel
 * knows nothing about what the items are: choosing one runs its command, and
 * that command's result usually replaces the menu. Typing filters the items.
 */
export class MenuPanel {
  view: MenuView | null = null;
  filter = '';
  selected = 0;
  private offset = 0;

  get open(): boolean {
    return this.view !== null;
  }

  show(view: MenuView): void {
    this.view = view;
    this.filter = '';
    this.selected = 0;
    this.offset = 0;
  }

  close(): void {
    this.view = null;
  }

  items(): MenuItem[] {
    const needle = this.filter.toLowerCase();
    const all = this.view?.items ?? [];
    return needle === '' ? all : all.filter((item) => `${item.label} ${item.detail ?? ''}`.toLowerCase().includes(needle));
  }

  /** A typed character filters the list. */
  type(text: string): PanelOutcome {
    this.setFilter(this.filter + text);
    return { type: 'redraw' };
  }

  key(key: PanelKey): PanelOutcome {
    const view = this.view;
    if (view === null) return { type: 'close' };
    const items = this.items();
    if (key === 'escape') return { type: 'close' };
    if (key === 'up' || key === 'down') this.move(key === 'up' ? -1 : 1, items.length);
    else if (key === 'enter') {
      const command = items[this.selected]?.command;
      return command === undefined ? { type: 'redraw' } : { type: 'run', command };
    } else if (key === 'tab') return this.nextTab(view);
    else if (key === 'backspace' && this.filter !== '') this.setFilter(this.filter.slice(0, -1));
    else if ((key === 'back' || key === 'backspace') && view.back !== undefined) return { type: 'run', command: view.back };
    return { type: 'redraw' };
  }

  private setFilter(filter: string): void {
    this.filter = filter;
    this.selected = 0;
    this.offset = 0;
  }

  private itemRows(style: Style, width: number): string[] {
    const items = this.items();
    if (items.length === 0) return [style.dim(truncate(`  ${sanitize(this.view?.empty ?? 'nothing here')}`, width))];
    const shown = items.slice(this.offset, this.offset + WINDOW).map((item, index) => {
      const active = this.offset + index === this.selected;
      const label = `${active ? '❯' : ' '} ${sanitize(item.label)}`;
      const detail = item.detail === undefined ? '' : `  ${style.dim(sanitize(item.detail))}`;
      return truncate(active ? `${style.cyan(style.bold(label))}${detail}` : `${label}${detail}`, width);
    });
    const more = items.length - (this.offset + shown.length);
    return more > 0 ? [...shown, style.dim(`  … ${more} more`)] : shown;
  }

  private nextTab(view: MenuView): PanelOutcome {
    const tabs = view.tabs ?? [];
    if (tabs.length === 0) return { type: 'redraw' };
    const current = tabs.findIndex((tab) => tab.active);
    const next = tabs[(current + 1) % tabs.length];
    return next === undefined ? { type: 'redraw' } : { type: 'run', command: next.command };
  }

  private move(delta: number, count: number): void {
    if (count === 0) return;
    this.selected = (this.selected + delta + count) % count;
    if (this.selected < this.offset) this.offset = this.selected;
    if (this.selected >= this.offset + WINDOW) this.offset = this.selected - WINDOW + 1;
  }

  rows(style: Style, width: number): string[] {
    const view = this.view;
    if (view === null) return [];
    const tabs = (view.tabs ?? []).map((tab) => (tab.active ? style.bold(style.cyan(`[${sanitize(tab.label)}]`)) : style.dim(sanitize(tab.label)))).join('  ');
    const rows = [truncate(`${style.bold(sanitize(view.title))}${tabs === '' ? '' : `   ${tabs}`}`, width)];
    for (const line of view.lines ?? []) rows.push(truncate(`  ${sanitize(line)}`, width));
    rows.push(truncate(style.dim(`  filter: ${sanitize(this.filter)}▏`), width));
    rows.push(...this.itemRows(style, width));
    const hints = ['↑/↓ choose', 'Enter open', ...(view.tabs?.length ? ['Tab next tab'] : []), ...(view.back ? ['← back'] : []), 'Esc close', 'type to filter'];
    rows.push(style.dim(truncate(`  ${hints.join(' · ')}`, width)));
    return rows;
  }
}

export interface PanelDeps {
  panel: MenuPanel;
  screen: { readonly interactive: boolean; print(line: string): void; refresh(): void };
  client: { runCommand(name: string, args: string): Promise<CommandResult>; refreshCommands(): Promise<void> };
  perform: (action: ClientAction) => void;
  error: (message: string) => void;
}

/** Drives a MenuPanel: keys in, item commands out to the daemon, the next menu back in. */
export class PanelController {
  private readonly deps: PanelDeps;

  constructor(deps: PanelDeps) {
    this.deps = deps;
  }

  /** Opens a menu; without a live screen it is printed so pipes still see it. */
  show(view: MenuView): void {
    const { screen } = this.deps;
    if (!screen.interactive) {
      const items = view.items.map((item) => `  ${item.label}${item.detail === undefined ? '' : `  ${item.detail}`}`);
      for (const line of [view.title, ...(view.lines ?? []), ...items]) screen.print(sanitize(line));
      return;
    }
    this.deps.panel.show(view);
    screen.refresh();
  }

  input(input: PanelKey | { text: string }): void {
    const { panel } = this.deps;
    const outcome = typeof input === 'string' ? panel.key(input) : panel.type(input.text);
    if (outcome.type === 'close') panel.close();
    else if (outcome.type === 'run') void this.run(outcome.command);
    this.deps.screen.refresh();
  }

  /** Runs an item's command; a result without a new menu closes the panel. Commands may have changed (installs), so they are fetched again. */
  private async run(line: string): Promise<void> {
    const space = line.indexOf(' ');
    const [name, args] = space < 0 ? [line, ''] : [line.slice(0, space), line.slice(space + 1)];
    try {
      const result = await this.deps.client.runCommand(name, args);
      if (!result.actions.some((action) => action.type === 'menu')) this.deps.panel.close();
      for (const action of result.actions) this.deps.perform(action);
      await this.deps.client.refreshCommands().catch(() => undefined);
    } catch (error) {
      this.deps.panel.close();
      this.deps.error(error instanceof Error ? error.message : String(error));
    }
    this.deps.screen.refresh();
  }
}
