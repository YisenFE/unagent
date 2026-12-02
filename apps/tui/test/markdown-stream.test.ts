import { describe, expect, it } from 'vitest';
import { createStyle } from '../src/style.ts';
import { MarkdownStream, type MarkdownHost } from '../src/markdown/index.ts';

interface FakeHost {
  host: MarkdownHost;
  committed: string[];
  partials: string[];
}

const makeHost = (interactive = true, width = 80): FakeHost => {
  const committed: string[] = [];
  const partials: string[] = [];
  const host: MarkdownHost = {
    width: () => width,
    interactive,
    commit: (rows) => committed.push(...rows),
    // Screen.setPartial is a no-op in plain mode; mirror that in the fake.
    replacePartial: (text) => {
      if (interactive) partials.push(text);
    },
  };
  return { host, committed, partials };
};

const lastPartial = (fake: FakeHost): string => fake.partials.at(-1) ?? '';

describe('MarkdownStream', () => {
  it('keeps an open paragraph in the live region and commits it once sealed', () => {
    const fake = makeHost();
    const stream = new MarkdownStream(fake.host, createStyle(false));

    stream.append('hello ');
    expect(fake.committed).toEqual([]);
    expect(lastPartial(fake)).toContain('hello');

    stream.append('world\n\n');
    expect(fake.committed.join('\n')).toContain('hello world');
    expect(lastPartial(fake)).toBe('');

    const rows = stream.finish();
    expect(rows.join('\n')).toContain('hello world');
    expect(lastPartial(fake)).toBe('');
  });

  it('repaints an open code block and commits the framed block when the fence closes', () => {
    const fake = makeHost();
    const stream = new MarkdownStream(fake.host, createStyle(false));

    stream.append('```ts\n');
    expect(lastPartial(fake)).toContain('┌');
    expect(lastPartial(fake)).toContain('ts');
    expect(fake.committed).toEqual([]);

    stream.append('const a = 1;\n```');
    const all = fake.committed.join('\n');
    expect(all).toContain('│ const a = 1;');
    expect(all).toContain('└');
  });

  it('upgrades a paragraph into a table once the separator row arrives', () => {
    const fake = makeHost();
    const stream = new MarkdownStream(fake.host, createStyle(false));

    stream.append('| h1 | h2 |\n');
    expect(lastPartial(fake)).not.toContain('┌');
    stream.append('| -- | -- |\n');
    expect(lastPartial(fake)).toContain('┌');
    stream.append('| a | b |\n\n');
    expect(fake.committed.join('\n')).toContain('h1');
    expect(fake.committed.join('\n')).toContain('└');
  });

  it('commits nothing to the live region in plain mode and flushes everything on finish', () => {
    const fake = makeHost(false);
    const stream = new MarkdownStream(fake.host, createStyle(false));

    stream.append('part one\n\npart two');
    expect(fake.committed.join('\n')).toContain('part one');
    expect(fake.partials).toEqual([]);
    expect(stream.finish().join('\n')).toContain('part two');
  });

  it('promotes the head of a very tall open code block to scrollback', () => {
    const fake = makeHost(true, 80);
    const stream = new MarkdownStream(fake.host, createStyle(false));
    const lines = Array.from({ length: 20 }, (_, i) => `line ${i}`).join('\n');

    stream.append(`\`\`\`\n${lines}`);
    expect(fake.committed.length).toBeGreaterThan(0);
    expect(lastPartial(fake).split('\n').length).toBeLessThanOrEqual(12);
    stream.finish();
    const all = [...fake.committed].join('\n');
    expect(all).toContain('line 0');
    expect(all).toContain('line 19');
  });

  it('resets all state between turns', () => {
    const fake = makeHost();
    const stream = new MarkdownStream(fake.host, createStyle(false));
    stream.append('first\n\n');
    stream.reset();
    expect(stream.lines).toEqual([]);
    stream.append('second');
    expect(fake.partials.at(-1)).toContain('second');
    expect(fake.committed).not.toContain('second');
  });

  it('sanitizes control characters from model output', () => {
    const fake = makeHost();
    const stream = new MarkdownStream(fake.host, createStyle(false));
    stream.append('safe \u001b[31mred\u001b[39m text');
    expect(stream.finish().join('\n')).not.toContain('\u001b');
  });
});
