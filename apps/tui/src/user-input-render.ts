import type { Style } from './style.ts';
import { describeSubagent } from './render.ts';
import type { PendingUserInput } from './user-inputs.ts';

/** Plain pipe/test fallback. Interactive terminals use buildView's selectable list. */
export const userInputPrompt = (request: PendingUserInput, style: Style): string => {
  const asker = request.subagent === null ? '' : `${style.magenta(describeSubagent(request.subagent))} asks: `;
  const heading = request.header === undefined ? '' : `${request.header} · `;
  const choices = request.options.map((option, index) => `${index + 1}) ${option.label}`);
  if (request.allowSupplement) choices.push(`${request.options.length + 1}) type your answer`);
  return `${style.yellow('?')} ${asker}${style.bold(`${heading}${request.question}`)}\n  ${choices.join('  ')}\n  Answer with a number, or type your supplementary answer.`;
};
