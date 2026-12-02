import { describe, expect, it } from 'vitest';
import { parseBlocks, splitRow, type Block } from '../src/markdown/index.ts';

const kinds = (text: string): string[] => parseBlocks(text).map((block) => block.kind);
const find = <K extends Block['kind']>(text: string, kind: K): Extract<Block, { kind: K }> =>
  parseBlocks(text).find((block): block is Extract<Block, { kind: K }> => block.kind === kind) as Extract<Block, { kind: K }>;

describe('parseBlocks', () => {
  it('parses headings with their level and sealed paragraphs', () => {
    const blocks = parseBlocks('# Title\n\nbody text');
    expect(blocks[0]).toMatchObject({ kind: 'heading', level: 1, text: 'Title', open: false });
    expect(blocks[1]).toMatchObject({ kind: 'paragraph', lines: ['body text'], open: true });
  });

  it('groups consecutive non-blank lines into one paragraph', () => {
    const block = find('line one\nline two', 'paragraph');
    expect(block.lines).toEqual(['line one', 'line two']);
  });

  it('parses fenced code with language and keeps the block open until closed', () => {
    const open = parseBlocks('```ts\nconst a = 1;');
    expect(open[0]).toMatchObject({ kind: 'code', lang: 'ts', code: 'const a = 1;', open: true });

    const closed = parseBlocks('```ts\nconst a = 1;\n```');
    expect(closed[0]).toMatchObject({ kind: 'code', lang: 'ts', open: false });
  });

  it('treats everything literally inside a fence, including blank lines and markup', () => {
    const block = find('```\n\n# not a heading\n\n| not | table |\n```', 'code');
    expect(block.code).toBe('\n# not a heading\n\n| not | table |');
  });

  it('supports tilde fences and requires a matching fence length to close', () => {
    expect(kinds('~~~\ncode\n~~~')).toEqual(['code']);
    const unterminated = parseBlocks('~~~~\ncode\n~~~');
    expect(unterminated[0]).toMatchObject({ kind: 'code', open: true });
  });

  it('parses quotes, including continuation lines', () => {
    const block = find('> first\n> second', 'quote');
    expect(block.lines).toEqual(['first', 'second']);
  });

  it('parses bullet, ordered and task lists with nesting depth', () => {
    const block = find('- [ ] todo\n- [x] done\n  * nested\n1. first\n2. second', 'list');
    expect(block.items).toEqual([
      { level: 0, ordered: false, number: 0, task: 'todo', text: 'todo' },
      { level: 0, ordered: false, number: 0, task: 'done', text: 'done' },
      { level: 1, ordered: false, number: 0, task: undefined, text: 'nested' },
      { level: 0, ordered: true, number: 1, task: undefined, text: 'first' },
      { level: 0, ordered: true, number: 2, task: undefined, text: 'second' },
    ]);
  });

  it('folds indented continuation lines into the previous list item', () => {
    const block = find('- item\n  continued here', 'list');
    expect(block.items[0]?.text).toBe('item continued here');
  });

  it('parses GFM tables with header, alignment and rows', () => {
    const block = find('| name | age |\n| --- | :-: |\n| ada | 36 |', 'table');
    expect(block.header).toEqual(['name', 'age']);
    expect(block.align).toEqual(['left', 'center']);
    expect(block.rows).toEqual([['ada', '36']]);
  });

  it('restores escaped pipes inside table cells', () => {
    expect(splitRow('| a \\| b | c |')).toEqual(['a | b', 'c']);
  });

  it('parses horizontal rules and seals the previous block', () => {
    const blocks = parseBlocks('paragraph\n\n---');
    expect(blocks.map((block) => block.kind)).toEqual(['paragraph', 'hr']);
    const paragraph = blocks[0];
    expect(paragraph?.kind).toBe('paragraph');
    if (paragraph?.kind === 'paragraph') expect(paragraph.open).toBe(false);
  });

  it('marks every block but the last as sealed when separated by blank lines', () => {
    const blocks = parseBlocks('first\n\nsecond\n\nthird');
    const openFlags = blocks.flatMap((block) => (block.kind === 'paragraph' ? [block.open] : []));
    expect(openFlags).toEqual([false, false, true]);
  });

  it('keeps a growing table open while rows stream in', () => {
    const first = find('| h |\n| - |\n| a |', 'table');
    expect(first.open).toBe(true);
    const sealed = parseBlocks('| h |\n| - |\n| a |\n\nparagraph');
    expect(sealed[0]).toMatchObject({ kind: 'table', open: false });
  });
});
