import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import type { ModelChoice } from '@unagent/contracts';
import { MEMORY_TOOL_NAMES } from '@unagent/plugin-memory-local';
import { createKernel, type AgentCatalog, type ModelEntrySpec, type SessionConfig } from '@unagent/kernel';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { computeBuildId, hashText, settingsPath, socketEndpoint, unagentHome } from '@unagent/protocol';
import { BUILTIN_PLUGINS, defaultProfile, loadProfileFile, modelEntries } from './profile.ts';
import { agentCatalog } from './agent-settings.ts';
import { selectedModel } from './model-settings.ts';
import { startServer } from './server.ts';
import { applyEnvOverrides, loadSettings, type Settings } from './settings.ts';
import { restartRequiredSettingsHash } from './settings-policy.ts';
import { sessionConfigFromSettings } from './session-settings.ts';
import { provideApprovalSession } from './session-services.ts';
import { createSessionMcpHook } from './session-mcp.ts';
import { createSessionCatalogResolver } from './session-catalog.ts';
import { resolveCliVersion } from './version.ts';
import { createModelDiscovery, createSessionModelResolver } from './session-models.ts';
import { selectedModelTarget, writeSelectedModel } from './settings-write.ts';

const { values } = parseArgs({
  options: {
    'data-dir': { type: 'string' },
    socket: { type: 'string' },
    profile: { type: 'string' },
    settings: { type: 'string' },
  },
});

const exitWith = (message: string): never => {
  console.error(`unagent-daemon: ${message}`);
  process.exit(1);
};

const home = unagentHome();
const dataDir = resolve(values['data-dir'] ?? home);
const socketPath = resolve(values.socket ?? socketEndpoint(dataDir));
const settingsFile = resolve(values.settings ?? settingsPath(home));

/** Startup defaults. New sessions additionally re-read the few operator limits that are safe to scope per session. */
let startupSessionConfig: Partial<SessionConfig> = {};
/** Subagent catalog from settings.toml; profile files do not define one. */
let subagents: AgentCatalog | undefined;
/** Models `/model` may switch to; a profile file has none, so it keeps the startup model. */
let models: ModelEntrySpec[] | undefined;
/** The model the profile starts with, marked in `/model` until the session switches. */
let selected: string | undefined;
/** `[selected_model].reasoning_effort`: the effort fresh top-level sessions start with. */
let initialEffort: string | undefined;
/** Settings file this daemon runs with, reported to clients so they can spot later edits. */
let loadedSettings: { path: string; hash: string; restartHash: string | null } | null = null;
/** Writes a session's model back as `selected_model`; unset with --profile, which has no settings file. */
let onModelChange:
  | ((choice: ModelChoice, effort: string | null | undefined) => Promise<void>)
  | undefined;

/** Remember the model a session switched to, so the next daemon start runs it. */
const rememberModel = (file: string, settings: Settings) =>
  async (choice: ModelChoice, effort: string | null | undefined): Promise<void> => {
    const target = selectedModelTarget(choice, (settings.providers ?? []).map((provider) => provider.name));
    try {
      // A concrete effort pins [selected_model].reasoning_effort; null (reset to default)
      // and undefined (switch to a model with no effort choice) both clear it, matching the
      // session's reset override so a restart cannot re-pin the old model's level.
      await writeSelectedModel(file, target, effort);
      // The daemon's own write is not a change it should be restarted for.
      loadedSettings = {
        path: file,
        hash: hashText(await readFile(file, 'utf8')),
        restartHash: await restartRequiredSettingsHash(file),
      };
    } catch (error) {
      console.error(`unagent-daemon: could not save model/effort selection: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

/** Reloads settings for a newly created session without changing already-running sessions. */
const resolveSessionConfig = async (): Promise<Partial<SessionConfig>> => {
  if (values.profile !== undefined) return startupSessionConfig;
  const loaded = await loadSettings(settingsFile);
  if (loaded.status === 'created') throw new Error('unagent-daemon: created ' + loaded.file + '; configure it and create a new session');
  const settings = applyEnvOverrides(loaded.settings, process.env);
  return {
    ...startupSessionConfig,
    ...(settings.maxScriptCalls === undefined ? {} : { maxScriptCalls: settings.maxScriptCalls }),
    ...(settings.scriptHintAfter === undefined ? {} : { scriptHintEvery: settings.scriptHintAfter }),
    ...sessionConfigFromSettings(settings),
  };
};

const buildPlugins = async () => {
  if (values.profile !== undefined) return loadProfileFile(values.profile);
  const file = settingsFile;
  const loaded = await loadSettings(file);
  if (loaded.status === 'created') {
    return exitWith(`created ${loaded.file} as a fully commented reference. Open it, configure at least one model in section 1 (api_key or api_key_env), then run unagent again`);
  }
  for (const warning of loaded.warnings) console.warn(`unagent-daemon: warning: ${warning}`);
  loadedSettings = {
    path: file,
    hash: hashText(await readFile(file, 'utf8')),
    restartHash: await restartRequiredSettingsHash(file),
  };
  const settings = applyEnvOverrides(loaded.settings, process.env);
  const chosen = selectedModel(settings);
  startupSessionConfig = {
    maxContextTokens: chosen.contextWindow,
    ...(settings.maxScriptCalls === undefined ? {} : { maxScriptCalls: settings.maxScriptCalls }),
    ...(settings.scriptHintAfter === undefined ? {} : { scriptHintEvery: settings.scriptHintAfter }),
  };
  subagents = agentCatalog(settings, BUILTIN_PLUGINS);
  // Until cross-provider switching is handled, only the plugin the session starts on is offered.
  models = modelEntries(settings, chosen.plugin);
  selected = chosen.name;
  initialEffort = settings.selectedEffort;
  onModelChange = rememberModel(file, settings);
  return defaultProfile(dataDir, settings);
};

const plugins = await buildPlugins().catch((error: unknown) => exitWith(error instanceof Error ? error.message : String(error)));
const modelDiscovery = values.profile !== undefined ? undefined : createModelDiscovery(settingsFile, dataDir);
const resolveSessionModels =
  values.profile !== undefined || modelDiscovery === undefined
    ? undefined
    : createSessionModelResolver(settingsFile, dataDir, modelDiscovery);
const provideSessionMcp = values.profile !== undefined ? undefined : createSessionMcpHook(settingsFile);
const resolveSessionCatalog =
  values.profile !== undefined || modelDiscovery === undefined
    ? undefined
    : createSessionCatalogResolver(settingsFile, modelDiscovery);
const extraBaseToolNames = values.profile !== undefined ? undefined : () => [...MEMORY_TOOL_NAMES];
const provideSessionServices = async (scope: Parameters<typeof provideApprovalSession>[0], config: Parameters<typeof provideApprovalSession>[1]): Promise<void> => {
  await provideApprovalSession(scope, config);
  await provideSessionMcp?.(scope);
};
const kernel = await createKernel({ plugins, session: resolveSessionConfig, provideSessionServices, ...(extraBaseToolNames === undefined ? {} : { extraBaseToolNames }), ...(resolveSessionModels === undefined ? {} : { resolveSessionModels }), ...(resolveSessionCatalog === undefined ? {} : { resolveSessionCatalog }), ...(subagents === undefined ? {} : { subagents }), ...(models === undefined ? {} : { models }), ...(selected === undefined ? {} : { selectedModel: selected }), ...(initialEffort === undefined ? {} : { initialEffort }), onModelChange: (choice, effort) => void onModelChange?.(choice, effort) }).catch((error: unknown) => exitWith(error instanceof Error ? error.message : String(error)));
const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));
const build = await computeBuildId(repoRoot);
const version = await resolveCliVersion();
const control = {
  info: { name: 'unagent-daemon', version, build, pid: process.pid, settings: loadedSettings },
  shutdown: (reason: string) => void shutdown(`client request (${reason})`),
};
const server = await startServer(kernel, socketPath, control).catch(async (error: unknown) => {
  await kernel.dispose();
  return exitWith(error instanceof Error ? error.message : String(error));
});
console.log(`unagent-daemon listening on ${socketPath} (build ${build}, pid ${process.pid})`);

let stopping = false;
const shutdown = async (signal: string): Promise<void> => {
  if (stopping) return;
  stopping = true;
  console.log(`unagent-daemon: ${signal}, shutting down`);
  await server.close();
  await kernel.dispose();
  process.exit(0);
};
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
