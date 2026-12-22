import { HarnessError, configObject, configString, definePlugin } from '@unagent/contracts';
import { OpenAiResponsesProvider } from './provider.ts';

export { OpenAiResponsesProvider, ResponsesHttpError, type OpenAiResponsesOptions } from './provider.ts';
export { buildResponsesBody, type ResponsesBodyOptions } from './responses-messages.ts';
export { closingResponsesEvents, createResponsesStreamState, mapResponsesEvent, type ResponsesStreamState } from './responses-sse.ts';
export { readSseData } from './sse.ts';
export {
  RESPONSES_PROVIDER,
  ENCRYPTED_CONTENT_INCLUDE,
  createResponsesReasoningCapabilities,
  degradeResponsesReasoning,
  readReasoningItems,
  reasoningRawEvent,
  type ResponsesReasoningCapabilities,
  type ResponsesReasoningRawContent,
} from './reasoning.ts';

export interface ModelOpenAiResponsesConfig {
  baseUrl: string;
  model: string;
  apiKey: string | null;
  apiKeyEnv: string | null;
  headers: Record<string, string>;
  includeUsage: boolean;
  reasoningEffort: string | null;
  reasoningSummary: 'auto' | 'concise' | 'detailed' | null;
}

const readHeaders = (raw: unknown): Record<string, string> => {
  if (raw === undefined) return {};
  if (typeof raw !== 'object' || raw === null || Object.values(raw).some((value) => typeof value !== 'string')) {
    throw new HarnessError('config_invalid', 'model-openai-responses: "headers" must map names to strings');
  }
  return raw as Record<string, string>;
};

const readEffort = (config: Record<string, unknown>): string | null => {
  const value = config.reasoningEffort ?? null;
  if (value !== null && (typeof value !== 'string' || value === '')) {
    throw new HarnessError('config_invalid', 'model-openai-responses: "reasoningEffort" must be a non-empty string');
  }
  return value;
};

const readSummary = (config: Record<string, unknown>): ModelOpenAiResponsesConfig['reasoningSummary'] => {
  const value = config.reasoningSummary ?? null;
  if (value !== null && value !== 'auto' && value !== 'concise' && value !== 'detailed') {
    throw new HarnessError('config_invalid', 'model-openai-responses: "reasoningSummary" must be "auto", "concise" or "detailed"');
  }
  return value;
};

export const modelOpenAiResponses = definePlugin<ModelOpenAiResponsesConfig>({
  name: 'model-openai-responses',
  provides: ['model'],
  resolveConfig(raw) {
    const config = configObject('model-openai-responses', raw);
    if (config.apiKey !== undefined && (typeof config.apiKey !== 'string' || config.apiKey === '')) {
      throw new HarnessError('config_invalid', 'model-openai-responses: "apiKey" must be a non-empty string');
    }
    const apiKey = typeof config.apiKey === 'string' ? config.apiKey : null;
    const apiKeyEnv = apiKey !== null || config.apiKeyEnv === null
      ? null
      : configString('model-openai-responses', config, 'apiKeyEnv', 'OPENAI_API_KEY');
    if (config.includeUsage !== undefined && typeof config.includeUsage !== 'boolean') {
      throw new HarnessError('config_invalid', 'model-openai-responses: "includeUsage" must be a boolean');
    }
    return {
      baseUrl: configString('model-openai-responses', config, 'baseUrl'),
      model: configString('model-openai-responses', config, 'model'),
      apiKey,
      apiKeyEnv,
      headers: readHeaders(config.headers),
      includeUsage: config.includeUsage !== false,
      reasoningEffort: readEffort(config),
      reasoningSummary: readSummary(config),
    };
  },
  apply(ctx, config) {
    const apiKey = config.apiKey ?? (config.apiKeyEnv === null ? undefined : process.env[config.apiKeyEnv]);
    if (config.apiKeyEnv !== null && (apiKey === undefined || apiKey === '')) {
      throw new HarnessError('config_invalid', `model-openai-responses: environment variable ${config.apiKeyEnv} is not set`);
    }
    ctx.provide('model', new OpenAiResponsesProvider({
      baseUrl: config.baseUrl,
      model: config.model,
      apiKey,
      headers: config.headers,
      includeUsage: config.includeUsage,
      reasoningEffort: config.reasoningEffort,
      reasoningSummary: config.reasoningSummary,
    }));
  },
});
