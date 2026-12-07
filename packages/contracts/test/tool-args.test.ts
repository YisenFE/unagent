import { describe, expect, it } from 'vitest';
import { toolArgsAsObject, toolArgumentsJson } from '../src/messages.ts';

describe('toolArgsAsObject', () => {
  it('passes plain objects through unchanged', () => {
    const args = { path: 'a.txt', nested: { n: 1 } };
    expect(toolArgsAsObject(args)).toBe(args);
  });

  it('parses a JSON object string instead of treating the string as the value', () => {
    expect(toolArgsAsObject('{"path":"a.txt"}')).toEqual({ path: 'a.txt' });
  });

  it('falls back to an empty object for truncated or malformed argument strings', () => {
    const truncated = '{"path": "markdown.rs", "content": "fn x() {';
    expect(toolArgsAsObject(truncated)).toEqual({});
    expect(toolArgsAsObject('not json at all')).toEqual({});
  });

  it.each([
    ['an array', [1, 2]],
    ['null', null],
    ['a number', 42],
    ['undefined', undefined],
  ])('falls back to an empty object for %s', (_label, value) => {
    expect(toolArgsAsObject(value)).toEqual({});
  });
});

describe('toolArgumentsJson', () => {
  it('encodes object args once as JSON', () => {
    expect(toolArgumentsJson({ pattern: '*' })).toBe('{"pattern":"*"}');
  });

  it('never double-encodes a raw argument string', () => {
    // A valid JSON-object string is parsed first, so the endpoint's JSON.parse
    // yields an object rather than a string literal.
    expect(toolArgumentsJson('{"pattern":"*"}')).toBe('{"pattern":"*"}');
  });

  it('emits an object literal for malformed logged args', () => {
    const wire = toolArgumentsJson('{"path": "x.rs", "content": "fn ');
    expect(wire).toBe('{}');
    expect(JSON.parse(wire)).toEqual({});
  });
});
