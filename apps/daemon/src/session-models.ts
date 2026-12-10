import type { ModelDirectory } from '@unagent/contracts';
import { createModelDirectory, mergeModelEntries, type Scope, type SessionModelResolution } from '@unagent/kernel';
import { applyEnvOverrides, loadSettings } from './settings.ts';
import { modelEntries } from './profile.ts';
import { selectedModel } from './model-settings.ts';

interface ResolveArgs {
  scope: Scope;
  isNew: boolean;
}

/**
 * Builds a fresh model directory for a session from the current settings file,
 * so newly added `[models.*]` entries and a changed `[selected_model]` apply to
 * new sessions without a daemon restart. The directory is bound to the session
 * scope; its provider forks are disposed with the session.
 *
 * Only a genuinely new session shadows `model` with the fresh selection. Resume
 * keeps the startup/profile model (the log pins the conversation), and a
 * composition subagent that already owns `model` is left untouched.
 */
export const createSessionModelResolver = (settingsFile: string) => {
  const readFresh = async () => {
    const loaded = await loadSettings(settingsFile);
    if (loaded.status === 'created') return undefined;
    return applyEnvOverrides(loaded.settings, process.env);
  };

  const entriesFor = async (scope: Scope) => {
    const settings = await readFresh();
    if (settings === undefined) return undefined;
    const chosen = selectedModel(settings);
    const explicit = modelEntries(settings, chosen.plugin);
    const source = scope.tryGet('modelSource');
    const discovered = source === undefined ? [] : await source.list().catch(() => []);
    return { settings, chosen, entries: mergeModelEntries(explicit, discovered), hasSource: source !== undefined };
  };

  return async ({ scope, isNew }: ResolveArgs): Promise<SessionModelResolution | undefined> => {
    const built = await entriesFor(scope);
    if (built === undefined) return undefined;
    const { chosen, entries, hasSource } = built;
    if (entries.length === 0 && !hasSource) return undefined;

    const directory: ModelDirectory = createModelDirectory(
      scope,
      entries,
      hasSource
        ? async () => {
            const next = await entriesFor(scope);
            return next === undefined ? entries : next.entries;
          }
        : undefined,
    );

    if (isNew && !scope.ownsService('model')) {
      // Fail closed: an invalid fresh selection rejects session creation rather
      // than silently running the startup model.
      const opened = await directory.open(chosen.name);
      scope.provide('model', opened.provider);
    }

    return { directory, defaultModel: chosen.name };
  };
};
