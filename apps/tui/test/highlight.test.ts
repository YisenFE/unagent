import { describe, expect, it } from 'vitest';
import { padRow, selectedChip, selectedRow } from '../src/highlight.ts';
import { createStyle } from '../src/style.ts';
import { displayWidth, stripAnsi } from '../src/text.ts';

describe('selection highlight convention', () => {
  it('pads to the requested visible width', () => {
    expect(displayWidth(padRow('abc', 10))).toBe(10);
  });

  it('paints a full-width background bar and strips nested ANSI', () => {
    const style = createStyle(true);
    const row = selectedRow(style.cyan(style.bold('❯ model')), 30, style);
    expect(row).toContain('48;5;24');
    expect(displayWidth(row)).toBe(30);
    expect(stripAnsi(row)).toContain('❯ model');
  });

  it('is plain padded text without color', () => {
    const row = selectedRow('❯ x', 12, createStyle(false));
    expect(row).not.toContain('\u001b[');
    expect(row).toHaveLength(12);
  });

  it('renders an active chip with the same background token', () => {
    const chip = selectedChip('Models', createStyle(true));
    expect(chip).toContain('48;5;24');
    expect(stripAnsi(chip)).toContain('Models');
  });
});
