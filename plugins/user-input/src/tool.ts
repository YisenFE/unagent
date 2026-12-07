import type { AskHumanRequest, JsonValue, ToolDefinition, ToolErrorCode, UserInputOption } from '@unagent/contracts';

const MAX_OPTIONS = 9;
const MAX_QUESTION = 1_000;
const MAX_LABEL = 120;
const MAX_DESCRIPTION = 500;

const failed = (code: ToolErrorCode, message: string) => ({ status: 'error' as const, code, message });

const asText = (value: unknown, max: number): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  return text === '' ? undefined : text.slice(0, max);
};

const normalizeOption = (item: unknown): UserInputOption | { error: string } => {
  if (typeof item === 'string') {
    const label = asText(item, MAX_LABEL);
    return label === undefined ? { error: 'option labels must be non-empty strings' } : { label };
  }
  if (typeof item !== 'object' || item === null || Array.isArray(item)) {
    return { error: 'each option must be a string or object' };
  }
  const rawOption = item as Record<string, unknown>;
  const label = asText(rawOption.label, MAX_LABEL);
  if (label === undefined) return { error: 'option.label must be a non-empty string' };
  const description = asText(rawOption.description, MAX_DESCRIPTION);
  return description === undefined ? { label } : { label, description };
};

const normalizeOptions = (rawOptions: unknown): UserInputOption[] | { error: string } => {
  const optionsValue = rawOptions ?? [];
  if (!Array.isArray(optionsValue)) return { error: 'options must be an array' };
  if (optionsValue.length > MAX_OPTIONS) return { error: `options may contain at most ${MAX_OPTIONS} choices` };
  const options: UserInputOption[] = [];
  for (const item of optionsValue) {
    const option = normalizeOption(item);
    if ('error' in option) return option;
    options.push(option);
  }
  return options;
};

/** Validates model-supplied JSON at the tool boundary; the schema validator is not trusted to enforce every shape. */
export const normalizeAskHumanRequest = (input: JsonValue): AskHumanRequest | { error: string } => {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return { error: 'arguments must be an object' };
  const raw = input as Record<string, unknown>;
  const question = asText(raw.question, MAX_QUESTION);
  if (question === undefined) return { error: 'question must be a non-empty string' };

  const options = normalizeOptions(raw.options);
  if ('error' in options) return options;

  const allowSupplement = raw.allowSupplement === undefined ? true : raw.allowSupplement === true;
  if (options.length === 0 && !allowSupplement) return { error: 'ask_human requires options or allowSupplement: true' };

  const header = asText(raw.header, 24);
  return { question, options, allowSupplement, ...(header === undefined ? {} : { header }) };
};

/** Model-facing blocking question. The TUI renders options as an arrow-selectable list. */
export const askHumanTool: ToolDefinition = {
  name: 'ask_human',
  description: [
    'Ask the user a blocking question when you need a decision or missing context.',
    'Use concise mutually exclusive options (for example "Plan A" and "Plan B");',
    'the client automatically adds a supplementary free-text answer.',
    'Prefer one question per call. If the user cancels, continue with the best reasonable assumption.',
  ].join(' '),
  input: {
    type: 'object',
    additionalProperties: false,
    properties: {
      question: { type: 'string', minLength: 1, description: 'The question shown above the selectable list.' },
      header: { type: 'string', description: 'Optional very short heading, such as "Approach".' },
      options: {
        type: 'array',
        maxItems: MAX_OPTIONS,
        items: {
          oneOf: [
            { type: 'string', minLength: 1 },
            {
              type: 'object',
              additionalProperties: false,
              properties: {
                label: { type: 'string', minLength: 1, maxLength: MAX_LABEL },
                description: { type: 'string', maxLength: MAX_DESCRIPTION },
              },
              required: ['label'],
            },
          ],
        },
      },
      allowSupplement: { type: 'boolean', description: 'Add a free-text "supplement" row. Defaults to true.' },
    },
    required: ['question'],
  },
  annotations: { readOnly: true },
  async execute(input, ctx) {
    const request = normalizeAskHumanRequest(input);
    if ('error' in request) return failed('invalid_input', request.error);
    if (ctx.askHuman === undefined) return failed('failed', 'ask_human is unsupported: this runtime has no interactive user-input channel');

    const answer = await ctx.askHuman(request);
    if (answer === null) {
      return failed('failed', 'ask_human was cancelled before receiving a response; continue with your best judgment and do not repeat the same blocking question.');
    }
    return {
      status: 'ok',
      output: {
        answer: answer.text,
        ...(answer.selectedIndex === null ? {} : { selectedIndex: answer.selectedIndex }),
        custom: answer.custom,
      },
    };
  },
};
