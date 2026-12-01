import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { createKernel, type AgentCatalog, type ModelEntrySpec } from '@unagent/kernel';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { computeBuildId, defaultSocketPath, hashText, settingsPath, unagentHome } from '@unagent/protocol';
import { BUILTIN_PLUGINS, defaultProfile, loadProfileFile, modelEntries } from './profile.ts';
import { agentCatalog } from './agent-settings.ts';
import { selectedModel } from './model-settings.ts';
import { startServer } from './server.ts';
import { applyEnvOverrides, loadSettings } from './settings.ts';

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
const socketPath = resolve(values.socket ?? defaultSocketPath(dataDir));

/** Kernel session settings; only settings.toml can change them (profile files configure plugins only). */
let sessionConfig: { maxContextTokens?: number; maxScriptCalls?: number; scriptHintEvery?: number } = {};
/** Subagent catalog from settings.toml; profile files do not define one. */
let subagents: AgentCatalog | undefined;
/** Models `/model` may switch to; a profile file has none, so it keeps the startup model. */
let models: ModelEntrySpec[] | undefined;
/** The model the profile starts with, marked in `/model` until the session switches. */
let selected: string | undefined;
/** Settings file this daemon runs with, reported to clients so they can spot later edits. */
let loadedSettings: { path: string; hash: string } | null = null;

const buildPlugins = async () => {
  if (values.profile !== undefined) return loadProfileFile(values.profile);
  const file = resolve(values.settings ?? settingsPath(home));
  const loaded = await loadSettings(file);
  if (loaded.status === 'created') {
    return exitWith(`created ${loaded.file}; open it, set the model's api_key (or api_key_env), then run \`pnpm tui\` again`);
  }
  for (const warning of loaded.warnings) console.warn(`unagent-daemon: warning: ${warning}`);
  loadedSettings = { path: file, hash: hashText(await readFile(file, 'utf8')) };
  const settings = applyEnvOverrides(loaded.settings, process.env);
  const chosen = selectedModel(settings);
  sessionConfig = {
    maxContextTokens: chosen.contextWindow,
    ...(settings.maxScriptCalls === undefined ? {} : { maxScriptCalls: settings.maxScriptCalls }),
    ...(settings.scriptHintAfter === undefined ? {} : { scriptHintEvery: settings.scriptHintAfter }),
  };
  subagents = agentCatalog(settings, BUILTIN_PLUGINS);
  // Until cross-provider switching is handled, only the plugin the session starts on is offered.
  models = modelEntries(settings, chosen.plugin);
  selected = chosen.name;
  return defaultProfile(dataDir, settings);
};

const plugins = await buildPlugins().catch((error: unknown) => exitWith(error instanceof Error ? error.message : String(error)));
const kernel = await createKernel({ plugins, session: sessionConfig, ...(subagents === undefined ? {} : { subagents }), ...(models === undefined ? {} : { models }), ...(selected === undefined ? {} : { selectedModel: selected }) }).catch((error: unknown) => exitWith(error instanceof Error ? error.message : String(error)));
const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));
const build = await computeBuildId(repoRoot);
const control = {
  info: { name: 'unagent-daemon', build, pid: process.pid, settings: loadedSettings },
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
