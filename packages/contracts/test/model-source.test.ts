import { describe, expect, it } from 'vitest';
import { legacyModelNameFor, modelNameFor } from '../src/model-source.ts';

describe('modelNameFor', () => {
  it('keeps the full vendor id so long ids never collapse onto a short alias', () => {
    const shortId = 'model_api/example-serving-t-9x4';
    const longId = 'model_api/example-serving-test-20261128';
    expect(modelNameFor(shortId)).toBe('model-api-example-serving-t-9x4');
    expect(modelNameFor(longId)).toBe('model-api-example-serving-test-20261128');
    expect(modelNameFor(longId)).not.toBe(modelNameFor(shortId));
  });

  it('normalizes separators and strips leading non-letters', () => {
    expect(modelNameFor('Model API/Foo.Bar')).toBe('model-api-foo-bar');
    expect(modelNameFor('123-abc')).toBe('abc');
  });

  it('still gives a stable name for ids with no usable letters', () => {
    expect(modelNameFor('???')).toMatch(/^model-[a-z0-9]{3}$/);
  });

  it('legacyModelNameFor reproduces the old 32-char truncated alias', () => {
    expect(legacyModelNameFor('model_api/example-serving-test-20261128')).toBe('model-api-example-serving-te-iz5');
    expect(legacyModelNameFor('model_api/example-serving-t-9x4')).toBe('model-api-example-serving-t-9x4');
  });
});
