/**
 * Real-API smoke test for model-openai-compat. Not part of `pnpm check`.
 * Reads the model from ~/.unAgent/settings.toml (or --settings <file>);
 * UNAGENT_MODEL_BASE_URL / UNAGENT_MODEL / UNAGENT_API_KEY_ENV override single fields.
 *   node scripts/smoke-model.ts
 */
import { parseArgs } from 'node:util';
import { applyEnvOverrides, loadSettings, selectedModel } from '@unagent/daemon';
import { OpenAiCompatProvider } from '@unagent/plugin-model-openai-compat';
import { settingsPath, unagentHome } from '@unagent/protocol';

const { values } = parseArgs({ options: { settings: { type: 'string' } } });
const file = values.settings ?? settingsPath(unagentHome());
const loaded = await loadSettings(file);
if (loaded.status === 'created') {
  console.error(`created ${loaded.file}; fill in "model" and run again`);
  process.exit(2);
}
for (const warning of loaded.warnings) console.warn(`warning: ${warning}`);
const entry = selectedModel(applyEnvOverrides(loaded.settings, process.env));
if (entry.plugin !== 'model-openai-compat') {
  console.error(`the selected model "${entry.name}" uses ${entry.plugin}; this script only tests model-openai-compat`);
  process.exit(2);
}
const model = entry.config as { baseUrl: string; model: string; apiKey?: string; apiKeyEnv?: string; headers?: Record<string, string>; thinking?: 'enabled' | 'disabled'; reasoningEffort?: string };
const apiKey = model.apiKey ?? (model.apiKeyEnv === undefined ? undefined : process.env[model.apiKeyEnv]);
console.error(`model ${entry.name}: ${model.model} at ${model.baseUrl}`);

const provider = new OpenAiCompatProvider({
  baseUrl: model.baseUrl,
  model: model.model,
  apiKey,
  headers: model.headers ?? {},
  includeUsage: true,
  thinking: model.thinking ?? null,
  reasoningEffort: model.reasoningEffort ?? null,
});
const request = {
  system: 'You are a test. Call the echo tool with text "pong", then stop.',
  messages: [{ role: 'user' as const, content: 'ping' }],
  tools: [{ name: 'echo', description: 'Echo text back.', input: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } }],
};
// Two requests: the second sends the first answer (with its reasoning) back, the way a tool loop does.
const first: { text: string; reasoning: string; calls: { id: string; name: string; args: unknown }[] } = { text: '', reasoning: '', calls: [] };
for await (const event of provider.stream(request, AbortSignal.timeout(60_000))) {
  console.log(JSON.stringify(event));
  if (event.type === 'text.delta') first.text += event.text;
  if (event.type === 'reasoning.delta') first.reasoning += event.text;
  if (event.type === 'tool.call') first.calls.push(event);
}
if (first.calls.length === 0) {
  console.error('the model did not call the tool; skipping the follow-up request');
  process.exit(0);
}
console.error('--- follow-up request with the tool result');
const followUp = {
  ...request,
  messages: [
    ...request.messages,
    {
      role: 'assistant' as const,
      content: first.text,
      toolCalls: first.calls.map((call) => ({ id: call.id as never, name: call.name, args: call.args as never })),
      ...(first.reasoning === '' ? {} : { reasoning: first.reasoning }),
    },
    ...first.calls.map((call) => ({ role: 'tool' as const, callId: call.id as never, content: 'pong' })),
  ],
};
for await (const event of provider.stream(followUp, AbortSignal.timeout(60_000))) console.log(JSON.stringify(event));
