import type { ClientAction, CommandResult, MenuItem, MenuView } from '@unagent/contracts';
import type { Style } from './style.ts';
import { wrap } from './layout.ts';
import { displayWidth, sanitize, truncate } from './text.ts';

/** Item rows shown at once; more scroll into view. */
const WINDOW = 10;
/** Rows of text above the list, and of the selected item's preview, before they are cut. */
const MAX_LINES = 22;
const MAX_PREVIEW = 8;

/** Breaks at spaces; a word longer than the width is split by columns. CJK text has no spaces and breaks by columns too. */
export const wordWrap = (text: string, width: number): string[] => {
  const rows: string[] = [];
  let row = '';
  for (const word of text.split(' ')) {
    const candidate = row === '' ? word : `${row} ${word}`;
    if (displayWidth(candidate) <= width) {
      row = candidate;
      continue;
    }
    if (row !== '') rows.push(row);
    const pieces = wrap(word, width);
    row = pieces.pop() ?? '';
    rows.push(...pieces);
  }
  if (row !== '' || rows.length === 0) rows.push(row);
  return rows;
};

/** Wraps text lines to the width with an indent, cut to `max` rows. */
const block = (lines: readonly string[], width: number, max: number, style: Style): string[] => {
  // Every wrapped row keeps the indent, so a long description reads as one block.
  const rows = lines.flatMap((line) => (line === '' ? [''] : wordWrap(sanitize(line), Math.max(10, width - 2)).map((row) => `  ${row}`)));
  return rows.length <= max ? rows : [...rows.slice(0, max - 1), style.gray('  …')];
};

export type PanelKey = 'up' | 'down' | 'left' | 'right' | 'enter' | 'escape' | 'tab' | 'backspace';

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
    if (view === null || key === 'escape') return { type: 'close' };
    if (key === 'up' || key === 'down') {
      this.move(key === 'up' ? -1 : 1, this.items().length);
      return { type: 'redraw' };
    }
    if (key === 'enter') {
      const command = this.items()[this.selected]?.command;
      return command === undefined ? { type: 'redraw' } : { type: 'run', command };
    }
    return this.navigate(view, key);
  }

  /** Tab and Right: next tab; Left: previous tab, or back on a page without tabs; Backspace: edit the filter, then back. */
  private navigate(view: MenuView, key: PanelKey): PanelOutcome {
    const hasTabs = (view.tabs?.length ?? 0) > 0;
    if (key === 'tab' || key === 'right') return this.switchTab(view, 1);
    if (key === 'left') return hasTabs ? this.switchTab(view, -1) : this.back(view);
    if (key !== 'backspace') return { type: 'redraw' };
    if (this.filter === '') return this.back(view);
    this.setFilter(this.filter.slice(0, -1));
    return { type: 'redraw' };
  }

  private back(view: MenuView): PanelOutcome {
    return view.back === undefined ? { type: 'redraw' } : { type: 'run', command: view.back };
  }

  private setFilter(filter: string): void {
    this.filter = filter;
    this.selected = 0;
    this.offset = 0;
  }

  private itemRows(style: Style, width: number): string[] {
    const items = this.items();
    if (items.length === 0) return [style.gray(truncate(`  ${sanitize(this.view?.empty ?? 'nothing here')}`, width))];
    const shown = items.slice(this.offset, this.offset + WINDOW).map((item, index) => {
      const active = this.offset + index === this.selected;
      const label = `${active ? '❯' : ' '} ${sanitize(item.label)}`;
      const detail = item.detail === undefined ? '' : `  ${style.gray(sanitize(item.detail))}`;
      return truncate(active ? `${style.cyan(style.bold(label))}${detail}` : `${label}${detail}`, width);
    });
    const more = items.length - (this.offset + shown.length);
    return more > 0 ? [...shown, style.gray(`  … ${more} more`)] : shown;
  }

  private switchTab(view: MenuView, delta: 1 | -1): PanelOutcome {
    const tabs = view.tabs ?? [];
    if (tabs.length === 0) return { type: 'redraw' };
    const current = tabs.findIndex((tab) => tab.active);
    const next = tabs[(current + delta + tabs.length) % tabs.length];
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
    const tabs = (view.tabs ?? []).map((tab) => (tab.active ? style.bold(style.cyan(`[ ${sanitize(tab.label)} ]`)) : style.gray(sanitize(tab.label)))).join(style.gray(' · '));
    const rows = [truncate(`${style.bold(sanitize(view.title))}${tabs === '' ? '' : `   ${tabs}`}`, width)];
    rows.push(...block(view.lines ?? [], width, MAX_LINES, style));
    if ((view.items.length > 0 && view.tabs !== undefined) || this.filter !== '') rows.push(truncate(style.gray(`  filter: ${sanitize(this.filter)}▏`), width));
    rows.push(...this.itemRows(style, width));
    const preview = this.items()[this.selected]?.preview ?? [];
    if (preview.length > 0) rows.push(style.gray(`  ${'─'.repeat(Math.max(0, Math.min(40, width - 4)))}`), ...block(preview, width, MAX_PREVIEW, style));
    const hints = ['↑/↓ choose', 'Enter open', ...(view.tabs?.length ? ['←/→ switch provider'] : view.back ? ['← back'] : []), 'Esc close', 'type to filter'];
    rows.push(style.gray(truncate(`  ${hints.join(' · ')}`, width)));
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
      const tabs = (view.tabs ?? []).map((tab) => (tab.active ? `[ ${tab.label} ]` : tab.label)).join(' · ');
      for (const line of [view.title, tabs, ...(view.lines ?? []), ...items]) {
        if (line !== '') screen.print(sanitize(line));
      }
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
