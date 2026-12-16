import { chmod, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import { HarnessError } from '@unagent/contracts';
import type { SetupSaveResult, SetupTestResult } from '@unagent/protocol';
import { stringify } from 'smol-toml';
import { parseSettings } from './settings.ts';
import { PLACEHOLDER_KEY } from './model-settings.ts';
import {
  asRecord,
  configError,
  parseSetupDraft,
  parseTomlRoot,
  validateEndpoint,
  validateEnvName,
} from './setup-draft.ts';
import { readExistingInlineKey, readSettingsText } from './setup-fs.ts';

const redactSecret = (value: string, secret?: string): string => {
  if (secret === undefined || secret === '') return value;
  return value.split(secret).join('[REDACTED]');
};

export interface SetupTestOptions {
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
}

const resolveTestCredential = async (
  draft: ReturnType<typeof parseSetupDraft>,
  file: string,
  env: NodeJS.ProcessEnv,
): Promise<string> => {
  if (draft.credentialMode === 'env') {
    validateEnvName(draft.apiKeyEnv);
    const apiKey = env[draft.apiKeyEnv];
    if (apiKey === undefined || apiKey === '') {
      throw configError(`environment variable ${draft.apiKeyEnv} is not set in the daemon process`);
    }
    return apiKey;
  }
  const apiKey = draft.apiKey.trim() || (await readExistingInlineKey(file));
  if (apiKey === undefined || apiKey === '') throw configError('enter an API key before testing the connection');
  return apiKey;
};

const readProbeResponse = async (response: Response, model: string, apiKey: string): Promise<SetupTestResult> => {
  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw configError(redactSecret(`model endpoint returned HTTP ${response.status}: ${body.slice(0, 300)}`, apiKey));
  }
  await response.json().catch(() => undefined);
  return { ok: true, message: `Connection OK · ${model}`, model };
};

/** Minimal OpenAI-compatible chat/completions probe; max_tokens=1 keeps the request cheap. */
export const testSetupDraft = async (
  file: string,
  rawDraft: unknown,
  options: SetupTestOptions = {},
): Promise<SetupTestResult> => {
  const draft = parseSetupDraft(rawDraft);
  validateEndpoint(draft);
  const env = options.env ?? process.env;
  const apiKey = await resolveTestCredential(draft, file, env);

  const endpoint = `${draft.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const host = new URL(endpoint).host;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);
  try {
    const response = await (options.fetchImpl ?? fetch)(endpoint, {
      method: 'POST',
      signal: controller.signal,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model: draft.model,
        messages: [{ role: 'user', content: 'ping' }],
        max_tokens: 1,
        stream: false,
      }),
    });
    return await readProbeResponse(response, draft.model, apiKey);
  } catch (error) {
    if (error instanceof HarnessError) throw error;
    const detail = error instanceof Error ? error.message : String(error);
    throw configError(redactSecret(`could not reach ${host}: ${detail}`, apiKey));
  } finally {
    clearTimeout(timeout);
  }
};

const resolveSaveCredential = async (draft: ReturnType<typeof parseSetupDraft>, file: string): Promise<{ apiKey?: string; apiKeyEnv?: string }> => {
  if (draft.credentialMode === 'env') {
    validateEnvName(draft.apiKeyEnv);
    return { apiKeyEnv: draft.apiKeyEnv };
  }
  const apiKey = draft.apiKey.trim() || (await readExistingInlineKey(file)) || '';
  if (apiKey === '' || apiKey === PLACEHOLDER_KEY) {
    throw configError('enter an API key, or choose environment variable and provide its name');
  }
  return { apiKey };
};

/** Structured TOML update: replaces only the wizard-owned model selection and preserves other tables. */
export const saveSetupDraft = async (file: string, rawDraft: unknown): Promise<SetupSaveResult> => {
  const draft = parseSetupDraft(rawDraft);
  validateEndpoint(draft);
  const credential = await resolveSaveCredential(draft, file);

  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  const text = (await readSettingsText(file)) ?? '';
  const root = parseTomlRoot(text, file);
  const models = asRecord(root.models) ?? {};
  const setupTable: Record<string, unknown> = {
    base_url: draft.baseUrl,
    model: draft.model,
  };
  if (credential.apiKeyEnv !== undefined) setupTable.api_key_env = credential.apiKeyEnv;
  if (credential.apiKey !== undefined) setupTable.api_key = credential.apiKey;
  models.setup = setupTable;
  root.models = models;
  // The wizard owns the active model. Remove the legacy table so its placeholder
  // or stale credentials cannot make parseSettings reject the saved file.
  delete root.model;
  root.selected_model = 'setup';

  const nextText = stringify(root);
  // Validate the exact bytes that will be renamed into place so an invalid
  // preserved section never leaves a half-configured file.
  parseSettings(file, nextText, process.env);

  const tempFile = join(dirname(file), `.${basename(file)}.${process.pid}.${randomUUID()}.tmp`);
  try {
    await writeFile(tempFile, nextText, { mode: 0o600 });
    await chmod(tempFile, 0o600);
    await rename(tempFile, file);
    await chmod(file, 0o600);
  } catch (error) {
    await rm(tempFile, { force: true }).catch(() => undefined);
    throw error;
  }
  return { restartRequired: true, setupRequired: false, settingsPath: file };
};
