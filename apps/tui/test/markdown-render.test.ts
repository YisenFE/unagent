import { describe, expect, it } from 'vitest';
import { createStyle } from '../src/style.ts';
import { renderMarkdown } from '../src/markdown/index.ts';

const plain = createStyle(false);
const color = createStyle(true);
const joined = (text: string, width?: number): string => renderMarkdown(text, plain, width).join('\n');

describe('renderMarkdown structure (no color)', () => {
  it('renders headings and paragraphs as plain text', () => {
    const out = joined('# Title\n\nbody');
    expect(out).toContain('Title');
    expect(out).toContain('body');
  });

  it('draws tables with box borders and aligned cells', () => {
    const out = joined('| name | age |\n| --- | --: |\n| ada | 36 |');
    expect(out).toContain('┌');
    expect(out).toContain('┬');
    expect(out).toContain('┐');
    expect(out).toContain('├');
    expect(out).toContain('┼');
    expect(out).toContain('└');
    expect(out).toContain('name');
    expect(out).toContain('ada');
    const rightAligned = out.split('\n').find((line) => line.includes('36')) ?? '';
    expect(rightAligned).toContain(' 36 ');
  });

  it('stacks table cells into labeled rows when the width is too narrow', () => {
    const out = joined('| very-long-header | another-long-header |\n| --- | --- |\n| value one | value two |', 12);
    expect(out).toContain('very-long-header: value one');
    expect(out).toContain('another-long-header: value two');
  });

  it('draws fenced code with a language label and a bottom edge when closed', () => {
    const out = joined('```ts\nconst a = 1;\n```');
    expect(out).toContain('┌');
    expect(out).toContain('ts');
    expect(out).toContain('│ const a = 1;');
    expect(out).toContain('└');
  });

  it('omits the bottom edge for an open (still streaming) code block', () => {
    const out = joined('```ts\nconst a = 1;');
    expect(out).toContain('┌');
    expect(out).not.toContain('└');
  });

  it('renders bullet, ordered and task list markers with indentation', () => {
    const out = joined('- [ ] todo\n- [x] done\n  * nested\n1. first');
    expect(out).toContain('☐ todo');
    expect(out).toContain('☑ done');
    expect(out).toContain('◦ nested');
    expect(out).toContain('1. first');
  });

  it('renders quote bars, rules and link destinations', () => {
    expect(joined('> quoted')).toContain('│ quoted');
    expect(joined('---')).toContain('─');
    const link = joined('[docs](https://example.com)');
    expect(link).toContain('docs');
    expect(link).toContain('https://example.com');
  });

  it('returns no rows for empty input', () => {
    expect(renderMarkdown('', plain)).toEqual([]);
  });
});

describe('renderMarkdown with color', () => {
  it('emits ANSI for bold text and code highlighting', () => {
    const out = renderMarkdown('**bold** and `code`\n\n```ts\nconst x = 1;\n```', color, 80).join('\n');
    expect(out).toContain('\u001b[1mbold\u001b[22m');
    expect(out).toContain('\u001b[36mcode\u001b[39m');
    expect(out).toContain('\u001b[35m\u001b[1mconst\u001b[22m\u001b[39m');
  });

  it('colors links with underline and blue', () => {
    const out = renderMarkdown('[docs](https://example.com)', color, 80).join('\n');
    expect(out).toContain('\u001b[4m\u001b[34mdocs\u001b[39m\u001b[24m');
  });
});
