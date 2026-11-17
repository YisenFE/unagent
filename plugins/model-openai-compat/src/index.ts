import { HarnessError, configObject, configString, definePlugin } from '@unagent/contracts';
import { OpenAiCompatProvider } from './provider.ts';

export { readSseData } from './sse.ts';
export { OpenAiCompatProvider, type OpenAiCompatOptions } from './provider.ts';

export interface ModelOpenAiCompatConfig {
  baseUrl: string;
  model: string;
  /** Name of the environment variable holding the API key; the key itself never goes into config. */
  apiKeyEnv: string | null;
  headers: Record<string, string>;
  includeUsage: boolean;
}

const readHeaders = (raw: unknown): Record<string, string> => {
  if (raw === undefined) return {};
  if (typeof raw !== 'object' || raw === null || Object.values(raw).some((value) => typeof value !== 'string')) {
    throw new HarnessError('config_invalid', 'model-openai-compat: "headers" must map names to strings');
  }
  return raw as Record<string, string>;
};

export const modelOpenAiCompat = definePlugin<ModelOpenAiCompatConfig>({
  name: 'model-openai-compat',
  provides: ['model'],
  resolveConfig(raw) {
    const config = configObject('model-openai-compat', raw);
    const apiKeyEnv = config.apiKeyEnv === null ? null : configString('model-openai-compat', config, 'apiKeyEnv', 'OPENAI_API_KEY');
    if (config.includeUsage !== undefined && typeof config.includeUsage !== 'boolean') {
      throw new HarnessError('config_invalid', 'model-openai-compat: "includeUsage" must be a boolean');
    }
    return {
      baseUrl: configString('model-openai-compat', config, 'baseUrl'),
      model: configString('model-openai-compat', config, 'model'),
      apiKeyEnv,
      headers: readHeaders(config.headers),
      includeUsage: config.includeUsage !== false,
    };
  },
  apply(ctx, config) {
    const apiKey = config.apiKeyEnv === null ? undefined : process.env[config.apiKeyEnv];
    if (config.apiKeyEnv !== null && (apiKey === undefined || apiKey === '')) {
      throw new HarnessError('config_invalid', `model-openai-compat: environment variable ${config.apiKeyEnv} is not set`);
    }
    ctx.provide('model', new OpenAiCompatProvider({ ...config, apiKey }));
  },
});
