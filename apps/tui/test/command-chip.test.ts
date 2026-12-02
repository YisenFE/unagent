import { describe, expect, it } from 'vitest';
import { commandDecorations, confirmedTokenMatches } from '../src/command-chip.ts';
import { layoutInput } from '../src/layout.ts';
import { createStyle } from '../src/style.ts';
import { stripAnsi } from '../src/text.ts';

describe('commandDecorations', () => {
  it('only chips after a confirmation', () => {
    expect(commandDecorations('/model ', createStyle(false), 'model')[0]).toEqual({ start: 0, end: 1, skip: true });
    // Typing (even an exact known command) or merely highlighting the menu keeps the raw string.
    expect(commandDecorations('/model ', createStyle(false))).toEqual([]);
    expect(commandDecorations('/model', createStyle(false))).toEqual([]);
    expect(commandDecorations('/mod', createStyle(false), 'model')).toEqual([]);
  });

  it('ignores a confirmation that no longer matches the typed token', () => {
    expect(commandDecorations('/other ', createStyle(false), 'model')).toEqual([]);
    expect(confirmedTokenMatches('/model arg', 'model')).toBe(true);
    expect(confirmedTokenMatches('/mode', 'model')).toBe(false);
  });

  it('keeps the chip while arguments are typed after the confirmed command', () => {
    expect(commandDecorations('/model gpt-5 ', createStyle(false), 'model')).toHaveLength(1);
  });

  it('adds bold accent SGR for the name when color is enabled', () => {
    const decorations = commandDecorations('/model ', createStyle(true), 'model');
    const name = decorations.find((decoration) => decoration.start === 1);
    expect(name?.open).toContain('\u001b[1m');
    expect(name?.open).toContain('36');
    expect(name?.close).toBeTruthy();
  });
});

describe('the chipped input layout', () => {
  it('removes the slash visually without moving the cursor indices', () => {
    const style = createStyle(false);
    const decorations = commandDecorations('/model ', style, 'model');
    const layout = layoutInput(style.cyan('❯ '), '  ', '/model ', 7, 40, decorations);
    expect(stripAnsi(layout.rows[0] ?? '')).toBe('❯ model ');
    // Prompt width 2 + five name chars + one typed space; the skipped slash adds no column.
    expect(layout.cursorCol).toBe(8);
  });

  it('keeps ordinary text untouched', () => {
    const layout = layoutInput('❯ ', '  ', 'hello', 5, 40);
    expect(layout.rows[0]).toBe('❯ hello');
    expect(layout.cursorCol).toBe(7);
  });
});
