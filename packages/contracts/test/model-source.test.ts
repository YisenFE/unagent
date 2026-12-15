import { describe, expect, it } from 'vitest';
import { modelNameFor } from '../src/model-source.ts';

describe('modelNameFor', () => {

  it('normalizes separators and strips leading non-letters', () => {
    expect(modelNameFor('Model API/Foo.Bar')).toBe('model-api-foo-bar');
    expect(modelNameFor('123-abc')).toBe('abc');
  });

  it('still gives a stable name for ids with no usable letters', () => {
    expect(modelNameFor('???')).toMatch(/^model-[a-z0-9]{3}$/);
  });

});
