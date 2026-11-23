import { agentLoopConformance } from '@unagent/conformance';
import { describe, it } from 'vitest';
import { loopDefault } from '../src/index.ts';

describe('loop-default conforms to agent-loop@1', () => {
  for (const conformanceCase of agentLoopConformance(() => ({ plugin: loopDefault }))) it(conformanceCase.name, conformanceCase.run);
});
