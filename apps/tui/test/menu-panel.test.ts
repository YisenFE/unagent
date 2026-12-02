import type { MenuView } from '@unagent/contracts';
import { describe, expect, it } from 'vitest';
import { createStyle } from '../src/index.ts';
import { MenuPanel, PanelController, wordWrap } from '../src/menu-panel.ts';

const style = createStyle(false);
const view = (items: string[], extra: Partial<MenuView> = {}): MenuView => ({
  title: 'Plugins', items: items.map((label) => ({ label, detail: `about ${label}`, command: `plugin details ${label}` })), ...extra,
});

describe('MenuPanel', () => {
  it('filters by typing, moves with the arrows and runs the chosen item', () => {
    const panel = new MenuPanel();
    panel.show(view(['alpha', 'beta', 'gamma']));
    panel.type('a');
    expect(panel.items().map((item) => item.label)).toEqual(['alpha', 'beta', 'gamma']);
    panel.type('m');
    expect(panel.items().map((item) => item.label)).toEqual(['gamma']);
    panel.key('backspace');
    panel.key('backspace');
    panel.key('down');
    expect(panel.key('enter')).toEqual({ type: 'run', command: 'plugin details beta' });
  });

  it('switches tabs, goes back and closes', () => {
    const panel = new MenuPanel();
    const tabs = [{ label: 'Discover', command: 'plugin', active: true }, { label: 'Installed', command: 'plugin installed', active: false }];
    panel.show(view(['x'], { tabs, back: 'plugin' }));
    expect(panel.key('right')).toEqual({ type: 'run', command: 'plugin installed' });
    expect(panel.key('left')).toEqual({ type: 'run', command: 'plugin installed' });
    expect(panel.key('backspace')).toEqual({ type: 'run', command: 'plugin' });
    expect(panel.key('escape')).toEqual({ type: 'close' });
    const rows = panel.rows(style, 80).join('\n');
    // The active tab is bracketed and cyan; the other recedes to gray.
    expect(rows).toContain('[ Discover ]');
    expect(rows).toContain('Installed');
    expect(rows).toContain('❯ x');
  });

  it('opens the next menu a command returns and closes when it returns none', async () => {
    const panel = new MenuPanel();
    const shown: string[] = [];
    const results = [{ actions: [{ type: 'menu' as const, menu: view(['details']) }] }, { actions: [{ type: 'print' as const, text: 'installed' }] }];
    const controller = new PanelController({
      panel, screen: { interactive: true, print: (line) => shown.push(line), refresh: () => undefined },
      client: { runCommand: async () => results.shift() ?? { actions: [] }, refreshCommands: async () => undefined },
      perform: (action) => (action.type === 'menu' ? panel.show(action.menu) : action.type === 'print' ? shown.push(action.text) : undefined),
      error: (message) => shown.push(message),
    });
    controller.show(view(['a']));
    controller.input('enter');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(panel.view?.items[0]?.label).toBe('details');
    controller.input('enter');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(panel.open).toBe(false);
    expect(shown).toEqual(['installed']);
  });

  it('wraps text at spaces, and splits only words longer than the width', () => {
    expect(wordWrap('confidence-based scoring to filter', 20)).toEqual(['confidence-based', 'scoring to filter']);
    expect(wordWrap('abcdefghij', 4)).toEqual(['abcd', 'efgh', 'ij']);
    expect(wordWrap('', 10)).toEqual(['']);
  });
});

describe('panel placement and package commands', () => {
  it('draws an open panel under the input box', async () => {
    const { buildView, emptyStatus } = await import('../src/index.ts');
    const rows = buildView({
      running: false, frame: 0, approval: null, text: '', cursor: 0, status: emptyStatus(), menu: null,
      sessionId: undefined, cwd: '/w', notice: '', panelRows: ['PANEL ROW'],
    }, style, 60).rows;
    const input = rows.findIndex((row) => row.startsWith('❯'));
    expect(rows.indexOf('PANEL ROW')).toBeGreaterThan(input);
  });

  it('finds package commands by full name and by the name after the package', async () => {
    const { matchCommands, menuPrefix } = await import('../src/commands.ts');
    const commands = [{ name: 'notes:today', description: '', aliases: [] }, { name: 'plugin', description: '', aliases: ['plugins'] }];
    expect(menuPrefix('/notes:to')).toBe('notes:to');
    expect(matchCommands(commands, 'notes:').map((command) => command.name)).toEqual(['notes:today']);
    expect(matchCommands(commands, 'to').map((command) => command.name)).toEqual(['notes:today']);
    expect(matchCommands(commands, 'p').map((command) => command.name)).toEqual(['plugin']);
  });
});
