import { describe, expect, it } from 'vitest';
import { modelKeyFor, modelNameFor, parseModelKey } from '../src/model-source.ts';

describe('modelNameFor', () => {

  it('normalizes separators and strips leading non-letters', () => {
    expect(modelNameFor('Model API/Foo.Bar')).toBe('model-api-foo-bar');
    expect(modelNameFor('123-abc')).toBe('abc');
  });

  it('still gives a stable name for ids with no usable letters', () => {
    expect(modelNameFor('???')).toMatch(/^model-[a-z0-9]{3}$/);
  });

});

describe('modelKeyFor', () => {
  it('keeps the raw vendor id and provider apart', () => {
    const key = modelKeyFor('codex', 'demo-1.2');
    expect(key).toBe('codex/demo-1.2');
    expect(parseModelKey(key)).toEqual({ provider: 'codex', id: 'demo-1.2' });
  });

  it('keeps slashes inside the raw id and parses only the first separator', () => {
    const key = modelKeyFor('relay', 'org/Model.V2');
    expect(parseModelKey(key)).toEqual({ provider: 'relay', id: 'org/Model.V2' });
  });
});
