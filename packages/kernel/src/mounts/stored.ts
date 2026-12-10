import {
  HarnessError,
  definePlugin,
  type ModelCallResult,
  type PluginRunner,
  type PluginStore,
  type SessionEvent,
  type StoredPluginInfo,
  type TurnHandle,
} from '@unagent/contracts';
import { isToolName } from '../tools/registry.ts';
import type { PreparedMount } from './registry.ts';

/** Model requests one turn of a model-written loop may make. A kernel constant, not a setting. */
export const MAX_DYNAMIC_LOOP_STEPS = 50;
/** Input plus output tokens one turn of a model-written loop may use. A kernel constant, not a setting. */
export const MAX_DYNAMIC_LOOP_TOKENS = 2_000_000;

/** A saved version, pinned by its hash; what the user approved and what the log records. */
export interface StoredPin {
  version: number;
  sha256: string;
}

const violation = (message: string): HarnessError => new HarnessError('contract_violation', message);

const tokensUsed = (events: readonly SessionEvent[], turnId: string): number =>
  events.reduce((sum, event) => (event.type === 'model/usage' && event.turnId === turnId ? sum + event.usage.input + event.usage.output : sum), 0);

/**
 * The TurnHandle a model-written loop gets: the kernel's own, with a step and
 * token budget per turn. Over budget, callModel fails without calling the
 * model, so the loop can only end the turn.
 */
export const cappedTurn = (turn: TurnHandle, events: () => readonly SessionEvent[]): TurnHandle => {
  let steps = 0;
  const over = (): string | null => {
    if (steps >= MAX_DYNAMIC_LOOP_STEPS) return `this loop reached the kernel limit of ${MAX_DYNAMIC_LOOP_STEPS} model requests per turn`;
    const used = tokensUsed(events(), turn.turnId);
    return used >= MAX_DYNAMIC_LOOP_TOKENS ? `this loop reached the kernel limit of ${MAX_DYNAMIC_LOOP_TOKENS} tokens per turn` : null;
  };
  const capped: TurnHandle = {
    turnId: turn.turnId,
    signal: turn.signal,
    ...(turn.maxSteps === undefined ? {} : { maxSteps: turn.maxSteps }),
    history: () => turn.history(),
    runTool: (callId) => turn.runTool(callId),
    callModel: async (): Promise<ModelCallResult> => {
      const reason = over();
      if (reason !== null) return { kind: 'failed', step: steps, error: reason };
      steps += 1;
      return turn.callModel();
    },
  };
  return Object.freeze(capped);
};

export interface StoredDeps {
  store: PluginStore;
  runner: PluginRunner | undefined;
  events: () => readonly SessionEvent[];
}

/** The saved version to load: the pinned one, or the latest. Throws when it is gone or its hash differs. */
export const findStored = async (store: PluginStore, name: string, pin?: Partial<StoredPin>): Promise<StoredPluginInfo> => {
  const info = await store.get(name, pin?.version);
  if (info === undefined) throw violation(`no loadable or saved plugin named "${name}"${pin?.version === undefined ? '' : ` with version ${pin.version}`}; see plugin_list and plugin_search`);
  if (pin?.sha256 !== undefined && pin.sha256 !== info.sha256) throw violation(`plugin ${name}@${info.version} no longer has the approved hash; refusing it`);
  return info;
};

/**
 * A saved plugin as a mount: a plugin whose apply starts the source in the
 * runner's isolated process and registers its tools, or provides its loop
 * with the kernel's budget. Closing the scope stops the process.
 */
export const preparedStored = async (deps: StoredDeps, info: StoredPluginInfo): Promise<PreparedMount> => {
  const { store, runner } = deps;
  if (runner === undefined) throw violation('loading saved plugins needs a plugin runner in the profile');
  const source = await store.read(info);
  const label = `${info.name}@${info.version}`;
  const entry = {
    plugin: definePlugin<undefined>({
      name: `saved-${info.name}`,
      inject: info.kind === 'tool' ? ['tools'] : [],
      provides: info.kind === 'loop' ? ['agentLoop'] : [],
      resolveConfig: () => undefined,
      async apply(ctx) {
        const running = await runner.start(source, info.kind, label);
        ctx.effect(() => () => running.close());
        if (info.kind === 'loop') {
          ctx.provide('agentLoop', { contract: 'agent-loop@1', runTurn: (turn) => running.runTurn(cappedTurn(turn, deps.events)) });
          return;
        }
        for (const tool of running.tools) {
          if (!isToolName(`${info.name}.${tool.name}`)) throw violation(`plugin ${label}: tool name "${tool.name}" is invalid`);
          ctx.effect(() => ctx.get('tools').register({
            name: tool.name, description: tool.description, input: tool.input, annotations: { readOnly: tool.readOnly },
            execute: (input, exec) => running.callTool(tool.name, input, exec.signal),
          }));
        }
      },
    }),
  };
  return {
    name: info.name, slot: info.kind === 'loop' ? 'agentLoop' : 'tools', description: info.description, tools: [], entry,
    stored: { version: info.version, sha256: info.sha256 },
  };
};
