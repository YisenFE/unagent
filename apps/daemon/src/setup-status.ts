import type { SetupDraft, SetupStatusReason, SetupStatusResult } from '@unagent/protocol';
import { parseSettings } from './settings.ts';
import {
  credentialFromTable,
  defaultSetupDraft,
  draftFromRawRoot,
  inferSetupProvider,
  parseTomlRoot,
  tableAt,
} from './setup-draft.ts';
import { readSettingsText } from './setup-fs.ts';

export interface SetupInitialState {
  reason?: SetupStatusReason;
  error?: string;
}

interface SemanticStatus {
  draft: SetupDraft;
  hasInlineKey: boolean;
  hasApiKeyEnv: boolean;
}

const readSemanticStatus = (file: string, text: string): SemanticStatus | undefined => {
  const settings = parseSettings(file, text, process.env);
  const entry = settings.models.find((model) => model.name === settings.selectedModel);
  const config = entry?.config ?? {};
  const baseUrl = typeof config.baseUrl === 'string' ? config.baseUrl : undefined;
  const model = typeof config.model === 'string' ? config.model : undefined;
  if (baseUrl === undefined || model === undefined) return undefined;
  const apiKey = typeof config.apiKey === 'string' ? config.apiKey : undefined;
  const apiKeyEnv = typeof config.apiKeyEnv === 'string' ? config.apiKeyEnv : undefined;
  return {
    draft: {
      provider: inferSetupProvider(baseUrl),
      baseUrl,
      model,
      credentialMode: apiKeyEnv !== undefined ? 'env' : 'inline',
      apiKey: '',
      apiKeyEnv: apiKeyEnv ?? defaultSetupDraft().apiKeyEnv,
    },
    hasInlineKey: apiKey !== undefined && apiKey !== '',
    hasApiKeyEnv: apiKeyEnv !== undefined && apiKeyEnv !== '',
  };
};

const baseStatus = (file: string, initial: SetupInitialState): SetupStatusResult => ({
  setupRequired: true,
  reason: initial.reason ?? 'missing',
  settingsPath: file,
  draft: defaultSetupDraft(),
  hasInlineKey: false,
  hasApiKeyEnv: false,
  ...(initial.error === undefined ? {} : { error: initial.error }),
});

const applySemanticStatus = (status: SetupStatusResult, semantic: SemanticStatus | undefined, root: Record<string, unknown>): void => {
  if (semantic !== undefined) {
    status.draft = semantic.draft;
    status.draft.kind = tableAt(root, 'providers', 'setup') !== undefined ? 'provider' : 'model';
    status.hasInlineKey = semantic.hasInlineKey;
    status.hasApiKeyEnv = semantic.hasApiKeyEnv;
    status.reason = semantic.hasInlineKey || semantic.hasApiKeyEnv ? 'configured' : 'invalid_model';
    return;
  }
  status.draft = draftFromRawRoot(root);
};

const applyRawCredentials = (status: SetupStatusResult, root: Record<string, unknown>): void => {
  const credentials = credentialFromTable(tableAt(root, 'models', 'setup') ?? tableAt(root, 'model'));
  if (credentials.inline !== undefined) status.hasInlineKey = true;
  if (credentials.env !== undefined) status.hasApiKeyEnv = true;
};

const resolveReason = (
  initial: SetupInitialState,
  semanticError: string | undefined,
  status: SetupStatusResult,
): SetupStatusReason => {
  if (initial.reason !== undefined) return initial.reason;
  if (semanticError !== undefined) {
    return semanticError.includes('invalid TOML') ? 'invalid_settings' : 'invalid_model';
  }
  if (status.reason === 'configured') return 'configured';
  return status.hasInlineKey || status.hasApiKeyEnv ? 'configured' : 'no_model';
};

/** Best-effort non-secret status; semantic validation errors are retained for the wizard. */
export const readSetupStatus = async (file: string, initial: SetupInitialState = {}): Promise<SetupStatusResult> => {
  const status = baseStatus(file, initial);
  const text = await readSettingsText(file);
  if (text === null) return status;

  let root: Record<string, unknown>;
  try {
    root = parseTomlRoot(text, file);
  } catch (error) {
    return { ...status, reason: 'invalid_settings', error: error instanceof Error ? error.message : String(error) };
  }

  let semantic: SemanticStatus | undefined;
  let semanticError: string | undefined;
  try {
    semantic = readSemanticStatus(file, text);
  } catch (error) {
    semanticError = error instanceof Error ? error.message : String(error);
  }

  applySemanticStatus(status, semantic, root);
  applyRawCredentials(status, root);
  status.reason = resolveReason(initial, semanticError, status);
  if (semanticError !== undefined) status.error ??= semanticError;
  return status;
};
