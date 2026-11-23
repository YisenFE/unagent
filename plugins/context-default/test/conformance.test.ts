import { contextConformance } from '@unagent/conformance';
import { describe, it } from 'vitest';
import { contextDefault } from '../src/index.ts';

describe('context-default conforms to context@1', () => {
  for (const conformanceCase of contextConformance(() => ({ plugin: contextDefault }))) it(conformanceCase.name, conformanceCase.run);
});
