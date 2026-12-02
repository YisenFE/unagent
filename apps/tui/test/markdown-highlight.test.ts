import { describe, expect, it } from 'vitest';
import { createStyle } from '../src/style.ts';
import { highlightCode } from '../src/markdown/index.ts';

const ESC = '\u001b[';
const on = createStyle(true);
const off = createStyle(false);

describe('highlightCode', () => {
  it('returns the source unchanged when color is disabled', () => {
    expect(highlightCode('const a = 1;', 'ts', off)).toBe('const a = 1;');
  });

  it('returns prose languages (markdown/text) untouched even with color on', () => {
    expect(highlightCode('# heading', 'markdown', on)).toBe('# heading');
    expect(highlightCode('plain words', 'txt', on)).toBe('plain words');
  });

  it('paints keywords, strings and comments for TypeScript', () => {
    const out = highlightCode('const s = "hi"; // note', 'ts', on);
    expect(out).toContain(`${ESC}35m${ESC}1mconst${ESC}22m${ESC}39m`);
    expect(out).toContain(`${ESC}32m"hi"${ESC}39m`);
    expect(out).toContain(`${ESC}90m${ESC}3m// note${ESC}23m${ESC}39m`);
  });

  it('paints numbers and function calls', () => {
    const out = highlightCode('run(42)', 'js', on);
    expect(out).toContain(`${ESC}36mrun${ESC}39m`);
    expect(out).toContain(`${ESC}33m42${ESC}39m`);
  });

  it('resolves language aliases and falls back to generic heuristics', () => {
    const aliased = highlightCode('def f():\n    return 1', 'py', on);
    expect(aliased).toContain(`${ESC}35m${ESC}1mdef${ESC}22m${ESC}39m`);
    const unknown = highlightCode('x = "str" // comment', 'made-up-lang', on);
    expect(unknown).toContain(`${ESC}32m"str"${ESC}39m`);
    expect(unknown).toContain('// comment');
  });

  it('keeps block comments that span multiple lines in one dim style', () => {
    const out = highlightCode('/* line one\nline two */', 'js', on);
    expect(out.startsWith(`${ESC}90m${ESC}3m/* line one`)).toBe(true);
    expect(out.trimEnd().endsWith(`${ESC}23m${ESC}39m`)).toBe(true);
  });

  it('never lets a style bleed across lines', () => {
    const out = highlightCode('const a = 1;\nconst b = 2;', 'ts', on);
    // Every SGR opener on a line has its closer on that same line (ESC[ occurs in pairs).
    for (const line of out.split('\n')) {
      const sequenceCount = line.split(ESC).length - 1;
      expect(sequenceCount % 2).toBe(0);
    }
  });
});
