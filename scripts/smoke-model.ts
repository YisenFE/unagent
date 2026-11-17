/**
 * Real-API smoke test for model-openai-compat. Not part of `pnpm check`.
 *   UNAGENT_MODEL_BASE_URL=https://api.example.com/v1 UNAGENT_MODEL=some-model \
 *   UNAGENT_API_KEY_ENV=MY_KEY_VAR node scripts/smoke-model.ts
 */
import { OpenAiCompatProvider } from '@unagent/plugin-model-openai-compat';

const baseUrl = process.env.UNAGENT_MODEL_BASE_URL;
const model = process.env.UNAGENT_MODEL;
const keyEnv = process.env.UNAGENT_API_KEY_ENV ?? 'OPENAI_API_KEY';
if (baseUrl === undefined || model === undefined) {
  console.error('set UNAGENT_MODEL_BASE_URL and UNAGENT_MODEL');
  process.exit(2);
}

const provider = new OpenAiCompatProvider({ baseUrl, model, apiKey: process.env[keyEnv], headers: {}, includeUsage: true });
const request = {
  system: 'You are a test. Call the echo tool with text "pong", then stop.',
  messages: [{ role: 'user' as const, content: 'ping' }],
  tools: [{ name: 'echo', description: 'Echo text back.', input: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } }],
};
for await (const event of provider.stream(request, AbortSignal.timeout(60_000))) console.log(JSON.stringify(event));
