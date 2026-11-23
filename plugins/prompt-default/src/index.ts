import { definePlugin } from '@unagent/contracts';
import { defaultPromptBuilder } from './prompt.ts';

export { BASE_PROMPT, defaultPromptBuilder } from './prompt.ts';

/** Base instructions plus the workspace AGENTS.md. */
export const promptDefault = definePlugin<undefined>({
  name: 'prompt-default',
  provides: ['prompt'],
  resolveConfig: () => undefined,
  apply(ctx) {
    ctx.provide('prompt', defaultPromptBuilder);
  },
});
