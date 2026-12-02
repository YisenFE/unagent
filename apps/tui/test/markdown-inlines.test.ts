import { describe, expect, it } from 'vitest';
import { parseInlines, type Span } from '../src/markdown/index.ts';

const kinds = (text: string): Span['kind'][] => parseInlines(text).map((span) => span.kind);

describe('parseInlines', () => {
  it('parses bold, italic and strikethrough', () => {
    expect(kinds('**bold** and __also__')).toEqual(['bold', 'text', 'bold']);
    expect(kinds('*italic* and _also_')).toEqual(['italic', 'text', 'italic']);
    expect(kinds('~~gone~~')).toEqual(['strike']);
  });

  it('parses inline code, including double-backtick spans containing a tick', () => {
    const code = parseInlines('use `npm test` now')[1] as Extract<Span, { kind: 'code' }>;
    expect(code).toEqual({ kind: 'code', text: 'npm test' });
    const nested = parseInlines('``a`b``')[0] as Extract<Span, { kind: 'code' }>;
    expect(nested.text).toBe('a`b');
  });

  it('parses links and bare autolinks', () => {
    const link = parseInlines('[docs](https://example.com)')[0] as Extract<Span, { kind: 'link' }>;
    expect(link).toEqual({ kind: 'link', text: 'docs', url: 'https://example.com' });
    const auto = parseInlines('<https://example.com/x>')[0] as Extract<Span, { kind: 'link' }>;
    expect(auto.text).toBe('https://example.com/x');
  });

  it('ignores malformed links and keeps them as text', () => {
    expect(kinds('[unclosed](https://x.test)')).toEqual(['link']);
    expect(parseInlines('[no destination]()')[0]).toMatchObject({ kind: 'text' });
    expect(parseInlines('[space in url](https://a b)')[0]).toMatchObject({ kind: 'text' });
  });

  it('supports nested emphasis and merges adjacent text runs', () => {
    const bold = parseInlines('**bold with *italic* inside**')[0] as Extract<Span, { kind: 'bold' }>;
    expect(bold.children.map((span) => span.kind)).toEqual(['text', 'italic', 'text']);
    expect(parseInlines('plain')).toEqual([{ kind: 'text', text: 'plain' }]);
  });

  it('respects backslash escapes for punctuation', () => {
    const spans = parseInlines('not \\*italic\\* but **bold**');
    expect(spans[0]).toMatchObject({ kind: 'text', text: 'not *italic* but ' });
    expect(spans[1]).toMatchObject({ kind: 'bold' });
  });

  it('treats an unmatched marker as literal text', () => {
    expect(parseInlines('plain * star')).toEqual([{ kind: 'text', text: 'plain * star' }]);
  });
});
