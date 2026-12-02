import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { farewellLine, pixelMascot, playPixelIntro, renderHeader } from '../src/header.ts';
import { createStyle } from '../src/style.ts';
import { stripAnsi } from '../src/text.ts';

describe('renderHeader', () => {
  it('places model, full session id and cwd in the card', () => {
    const style = createStyle(false);
    const id = '123e4567-e89b-12d3-a456-426614174000';
    const rows = renderHeader({ cwd: '/Users/demo/unAgent', model: 'model-x', sessionId: id }, style, 100);
    const text = rows.join('\n');
    expect(text).toContain('unAgent');
    expect(text).toContain('model-x');
    expect(text).toContain(id);
    expect(text).toContain('/Users/demo/unAgent');
    // Every bordered row fits the requested box width.
    for (const row of rows) expect(stripAnsi(row).length).toBeLessThanOrEqual(82);
  });

  it('degrades to a compact header on narrow terminals', () => {
    const rows = renderHeader({ cwd: '/w', model: 'm', sessionId: 's' }, createStyle(false), 40);
    expect(rows.length).toBeLessThanOrEqual(2);
    expect(rows.join('\n')).toContain('unAgent');
  });

  it('builds a 16-wide mascot grid with a blinking variant', () => {
    expect(pixelMascot(false).length).toBe(12);
    expect(pixelMascot(true)).not.toEqual(pixelMascot(false));
  });

  it('skips the timed intro when color/animation is disabled', async () => {
    const output = new PassThrough();
    let written = '';
    output.on('data', (chunk: Buffer) => (written += chunk.toString()));
    await playPixelIntro(output, { cwd: '/w' }, createStyle(false), 80);
    expect(written).toBe('');
  });

  it('renders the farewell resume command in gray when styled', () => {
    const line = farewellLine('sess-1', createStyle(true));
    expect(stripAnsi(line)).toContain('unagent resume sess-1');
    expect(line).toContain('\u001b[90m');
    expect(farewellLine(undefined, createStyle(true))).toBe('');
    expect(farewellLine('s1', createStyle(false))).toContain('s1');
  });
});
