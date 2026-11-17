import { Ajv, type ValidateFunction } from 'ajv';
import { definePlugin, type JsonSchema, type SchemaValidator } from '@unagent/contracts';

/** JSON Schema validation for tool input, compiled once per schema object. */
export const createAjvValidator = (): SchemaValidator => {
  const ajv = new Ajv({ allErrors: true, strict: false });
  const cache = new WeakMap<JsonSchema, ValidateFunction>();
  return {
    validate(schema, value) {
      let check = cache.get(schema);
      if (check === undefined) {
        check = ajv.compile(schema);
        cache.set(schema, check);
      }
      if (check(value)) return null;
      return ajv.errorsText(check.errors, { dataVar: 'input' });
    },
  };
};

export const validatorAjv = definePlugin<undefined>({
  name: 'validator-ajv',
  provides: ['validator'],
  resolveConfig: () => undefined,
  apply(ctx) {
    ctx.provide('validator', createAjvValidator());
  },
});
