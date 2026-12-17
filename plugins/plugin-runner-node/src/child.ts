// Runs one model-written plugin. Started by runner.ts under the Node permission
// model (no file, child process, worker or addon access) inside the OS sandbox
// (no network, no writes). It talks to the daemon only over the IPC channel.
//
// This module has NO runtime imports: it is launched under the Node permission
// model where the runtime supports it (only its own file is readable) and, on
// macOS/Linux, inside the OS sandbox. Type-only imports are erased before
// execution.

import type { JsonValue, ToolResult } from '@unagent/contracts';

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

interface ToolLike {
  name: string;
  description: string;
  input: unknown;
  readOnly?: boolean;
  execute: (input: Json, context: { signal: AbortSignal }) => Promise<ToolResult> | ToolResult;
}

interface LoopPlugin {
  runTurn: (turn: TurnHandleLike) => Promise<unknown> | unknown;
}

type PluginModule = { default?: unknown };

interface TurnHandleLike {
  turnId: number;
  signal: AbortSignal;
  maxSteps?: number;
  history: () => Promise<unknown>;
  callModel: () => Promise<unknown>;
  runTool: (callId: number) => Promise<unknown>;
}

type IpcMessage =
  | { type: 'load'; source: string; kind: 'tool' | 'loop' }
  | { type: 'call'; id: number; name: string; input: Json }
  | { type: 'turn'; id: number; turnId: number; maxSteps?: number }
  | { type: 'abort'; id: number }
  | { type: 'script'; source: string }
  | { type: 'script-call-result'; id: number; result: unknown }
  | { type: 'script-abort' }
  | { type: 'turn-op-result'; opId: number; value?: unknown; error?: string }
  | Record<string, unknown>;

const send = (message: unknown): void => {
  process.send?.(message);
};
const describe = (error: unknown): string => (error instanceof Error ? error.message : String(error));

let plugin: Map<string, ToolLike> | LoopPlugin | undefined;
let kind: 'tool' | 'loop' | undefined;
/** Open tool calls and turns, by id: their abort controllers. */
const running = new Map<number, AbortController>();
/** Tool calls of a running script waiting for the daemon, by call id. */
const scriptCalls = new Map<number, (value: unknown) => void>();
let nextScriptCall = 0;
let scriptAbort: AbortController | undefined;

/**
 * Orchestration script: `export default async ({ call, signal }) => result`.
 * Each `call` goes to the daemon, which runs the tool through its pipeline.
 */
const runScript = async (source: string): Promise<void> => {
  scriptAbort = new AbortController();
  try {
    const module = (await import(`data:text/javascript;base64,${Buffer.from(source, 'utf8').toString('base64')}`)) as PluginModule;
    if (typeof module.default !== 'function') throw new Error('the script must default-export an async function ({ call, signal }) => result');
    const call = (name: string, args: Json = {}): Promise<unknown> => new Promise((resolve, reject) => {
      if (typeof name !== 'string') return reject(new Error('call(name, args): name must be a tool name'));
      const id = (nextScriptCall += 1);
      scriptCalls.set(id, resolve);
      send({ type: 'script-call', id, name, args });
    });
    const value = await (module.default as (input: { call: typeof call; signal: AbortSignal }) => unknown)(Object.freeze({ call, signal: scriptAbort.signal }));
    // Only JSON survives the trip to the model; anything else is reported, not silently mangled.
    const json = value === undefined ? null : (JSON.parse(JSON.stringify(value)) as Json);
    send({ type: 'script-done', value: json });
  } catch (error) {
    send({ type: 'script-done', error: describe(error) });
  }
};

/** TurnHandle calls waiting for the daemon, by op id. */
const pendingOps = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
let nextOp = 0;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

const readTools = (value: unknown): ToolLike[] => {
  if (!isObject(value) || !Array.isArray(value.tools) || value.tools.length === 0) throw new Error('a tool plugin must default-export { tools: [...] } with at least one tool');
  return value.tools.map((tool, index) => {
    if (!isObject(tool) || typeof tool.name !== 'string' || typeof tool.description !== 'string' || !isObject(tool.input) || typeof tool.execute !== 'function') {
      throw new Error(`tools[${index}] needs name, description, input (a JSON schema object) and execute(input, { signal })`);
    }
    return tool as unknown as ToolLike;
  });
};

const load = async (source: string, wanted: 'tool' | 'loop'): Promise<{ name: string; description: string; input: unknown; readOnly: boolean }[]> => {
  const module = (await import(`data:text/javascript;base64,${Buffer.from(source, 'utf8').toString('base64')}`)) as PluginModule;
  const value = module.default;
  kind = wanted;
  if (wanted === 'tool') {
    const tools = readTools(value);
    plugin = new Map(tools.map((tool) => [tool.name, tool]));
    return tools.map((tool) => ({ name: tool.name, description: tool.description, input: tool.input, readOnly: tool.readOnly === true }));
  }
  if (!isObject(value) || typeof value.runTurn !== 'function') throw new Error('a loop plugin must default-export { runTurn(turn) }');
  plugin = value as unknown as LoopPlugin;
  return [];
};

const toResult = (value: unknown): ToolResult => {
  if (isObject(value) && (value.status === 'ok' || value.status === 'error')) return value as unknown as ToolResult;
  return { status: 'ok', output: (value === undefined ? null : value) as JsonValue };
};

const callTool = async (id: number, name: string, input: Json): Promise<void> => {
  const tool = kind === 'tool' && plugin instanceof Map ? plugin.get(name) : undefined;
  if (tool === undefined) {
    send({ type: 'result', id, result: { status: 'error', code: 'unknown_tool', message: `no tool "${name}"` } });
    return;
  }
  const controller = new AbortController();
  running.set(id, controller);
  try {
    send({ type: 'result', id, result: toResult(await tool.execute(input, { signal: controller.signal })) });
  } catch (error) {
    send({ type: 'result', id, result: { status: 'error', code: 'failed', message: describe(error) } });
  } finally {
    running.delete(id);
  }
};

const op = (turnId: number, name: string, arg?: unknown): Promise<unknown> => new Promise((resolve, reject) => {
  const opId = (nextOp += 1);
  pendingOps.set(opId, { resolve, reject });
  send({ type: 'turn-op', id: turnId, opId, op: name, arg });
});

const runTurn = async (id: number, turnId: number, maxSteps?: number): Promise<void> => {
  if (kind !== 'loop' || !(plugin && 'runTurn' in plugin)) return send({ type: 'turn-done', id, error: 'this plugin is not a loop' });
  const loop = plugin as LoopPlugin;
  const controller = new AbortController();
  running.set(id, controller);
  const handle: TurnHandleLike = Object.freeze({
    turnId,
    signal: controller.signal,
    ...(maxSteps === undefined ? {} : { maxSteps }),
    history: () => op(id, 'history'),
    callModel: () => op(id, 'callModel'),
    runTool: (callId: number) => op(id, 'runTool', callId),
  });
  try {
    send({ type: 'turn-done', id, outcome: await loop.runTurn(handle) });
  } catch (error) {
    send({ type: 'turn-done', id, error: describe(error) });
  } finally {
    running.delete(id);
  }
};

/** One handler per message type from the daemon; unknown types are ignored. */
const HANDLERS: Record<string, (message: IpcMessage) => void | Promise<void>> = {
  load: (message) => {
    const m = message as Extract<IpcMessage, { type: 'load' }>;
    void load(m.source, m.kind).then(
      (tools) => send({ type: 'loaded', tools }),
      (error) => send({ type: 'load-failed', error: describe(error) }),
    );
  },
  call: (message) => {
    const m = message as Extract<IpcMessage, { type: 'call' }>;
    void callTool(m.id, m.name, m.input);
  },
  turn: (message) => {
    const m = message as Extract<IpcMessage, { type: 'turn' }>;
    void runTurn(m.id, m.turnId, m.maxSteps);
  },
  abort: (message) => {
    const m = message as Extract<IpcMessage, { type: 'abort' }>;
    running.get(m.id)?.abort();
  },
  script: (message) => {
    const m = message as Extract<IpcMessage, { type: 'script' }>;
    void runScript(m.source);
  },
  'script-call-result': (message) => {
    const m = message as Extract<IpcMessage, { type: 'script-call-result' }>;
    const resolve = scriptCalls.get(m.id);
    scriptCalls.delete(m.id);
    resolve?.(m.result);
  },
  'script-abort': () => scriptAbort?.abort(),
  'turn-op-result': (message) => {
    const m = message as Extract<IpcMessage, { type: 'turn-op-result' }>;
    const waiter = pendingOps.get(m.opId);
    pendingOps.delete(m.opId);
    if (m.error === undefined) waiter?.resolve(m.value);
    else waiter?.reject(new Error(m.error));
  },
};

process.on('message', (raw: unknown) => {
  const message = (raw ?? {}) as IpcMessage;
  const type = typeof (message as { type?: unknown }).type === 'string' ? (message as { type: string }).type : undefined;
  const handler = type === undefined ? undefined : HANDLERS[type];
  void handler?.(message);
});

process.on('disconnect', () => process.exit(0));
send({ type: 'ready' });
