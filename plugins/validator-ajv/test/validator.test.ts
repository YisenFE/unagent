import { describe, expect, it } from 'vitest';
import { createAjvValidator } from '../src/index.ts';

describe('validator-ajv', () => {
  const schema = { type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false };

  it('accepts valid input and explains invalid input', () => {
    const validator = createAjvValidator();
    expect(validator.validate(schema, { path: 'a.txt' })).toBeNull();
    expect(validator.validate(schema, { path: 1 })).toContain('input/path must be string');
    expect(validator.validate(schema, 'not an object')).toContain('must be object');
  });
});
