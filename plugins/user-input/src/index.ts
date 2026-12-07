import { definePlugin } from '@unagent/contracts';
import { createUserInputClient } from './inbox.ts';
import { askHumanTool } from './tool.ts';

export { createUserInputClient, type UserInputClient } from './inbox.ts';
export { askHumanTool, normalizeAskHumanRequest } from './tool.ts';

/** Live client inbox plus the built-in ask_human tool. */
export const userInput = definePlugin<undefined>({
  name: 'user-input',
  description: 'ask_human: arrow-selectable user questions with free-text supplements.',
  inject: ['tools'],
  provides: ['userInput', 'userInputInbox'],
  resolveConfig: () => undefined,
  apply(ctx) {
    const client = createUserInputClient();
    ctx.provide('userInput', client.prompter);
    ctx.provide('userInputInbox', client);
    ctx.effect(() => ctx.get('tools').register(askHumanTool));
  },
});
