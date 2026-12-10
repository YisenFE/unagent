// Runs one model-written plugin. Started by runner.ts under the Node permission
// model (no file, child process, worker or addon access) inside the OS sandbox
// (no network, no writes). It talks to the daemon only over the IPC channel.

const send = (message) => process.send(message);
const describe = (error) => (error instanceof Error ? error.message : String(error));

let plugin;
let kind;
/** Open tool calls and turns, by id: their abort controllers. */
const running = new Map();
/** Tool calls of a running script waiting for the daemon, by call id. */
const scriptCalls = new Map();
let nextScriptCall = 0;
let scriptAbort;

/**
 * Orchestration script: `export default async ({ call, signal }) => result`.
 * Each `call` goes to the daemon, which runs the tool through its pipeline.
 */
const runScript = async (source) => {
  scriptAbort = new AbortController();
  try {
    const module = await import(`data:text/javascript;base64,${Buffer.from(source, 'utf8').toString('base64')}`);
    if (typeof module.default !== 'function') throw new Error('the script must default-export an async function ({ call, signal }) => result');
    const call = (name, args = {}) => new Promise((resolve, reject) => {
      if (typeof name !== 'string') return reject(new Error('call(name, args): name must be a tool name'));
      const id = (nextScriptCall += 1);
      scriptCalls.set(id, resolve);
      send({ type: 'script-call', id, name, args });
    });
    const value = await module.default(Object.freeze({ call, signal: scriptAbort.signal }));
    // Only JSON survives the trip to the model; anything else is reported, not silently mangled.
    const json = value === undefined ? null : JSON.parse(JSON.stringify(value));
    send({ type: 'script-done', value: json });
  } catch (error) {
    send({ type: 'script-done', error: describe(error) });
  }
};

/** TurnHandle calls waiting for the daemon, by op id. */
const pendingOps = new Map();
let nextOp = 0;

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

const readTools = (value) => {
  if (!isObject(value) || !Array.isArray(value.tools) || value.tools.length === 0) throw new Error('a tool plugin must default-export { tools: [...] } with at least one tool');
  return value.tools.map((tool, index) => {
    if (!isObject(tool) || typeof tool.name !== 'string' || typeof tool.description !== 'string' || !isObject(tool.input) || typeof tool.execute !== 'function') {
      throw new Error(`tools[${index}] needs name, description, input (a JSON schema object) and execute(input, { signal })`);
    }
    return tool;
  });
};

const load = async (source, wanted) => {
  const module = await import(`data:text/javascript;base64,${Buffer.from(source, 'utf8').toString('base64')}`);
  const value = module.default;
  kind = wanted;
  if (wanted === 'tool') {
    const tools = readTools(value);
    plugin = new Map(tools.map((tool) => [tool.name, tool]));
    return tools.map((tool) => ({ name: tool.name, description: tool.description, input: tool.input, readOnly: tool.readOnly === true }));
  }
  if (!isObject(value) || typeof value.runTurn !== 'function') throw new Error('a loop plugin must default-export { runTurn(turn) }');
  plugin = value;
  return [];
};

const toResult = (value) => {
  if (isObject(value) && (value.status === 'ok' || value.status === 'error')) return value;
  return { status: 'ok', output: value === undefined ? null : value };
};

const callTool = async (id, name, input) => {
  const tool = kind === 'tool' ? plugin.get(name) : undefined;
  if (tool === undefined) return send({ type: 'result', id, result: { status: 'error', code: 'unknown_tool', message: `no tool "${name}"` } });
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

const op = (turn, name, arg) => new Promise((resolve, reject) => {
  const opId = (nextOp += 1);
  pendingOps.set(opId, { resolve, reject });
  send({ type: 'turn-op', id: turn, opId, op: name, arg });
});

const runTurn = async (id, turnId, maxSteps) => {
  if (kind !== 'loop') return send({ type: 'turn-done', id, error: 'this plugin is not a loop' });
  const controller = new AbortController();
  running.set(id, controller);
  const handle = Object.freeze({
    turnId,
    signal: controller.signal,
    ...(maxSteps === undefined ? {} : { maxSteps }),
    history: () => op(id, 'history'),
    callModel: () => op(id, 'callModel'),
    runTool: (callId) => op(id, 'runTool', callId),
  });
  try {
    send({ type: 'turn-done', id, outcome: await plugin.runTurn(handle) });
  } catch (error) {
    send({ type: 'turn-done', id, error: describe(error) });
  } finally {
    running.delete(id);
  }
};

/** One handler per message type from the daemon; unknown types are ignored. */
const HANDLERS = {
  load: (message) => load(message.source, message.kind).then((tools) => send({ type: 'loaded', tools }), (error) => send({ type: 'load-failed', error: describe(error) })),
  call: (message) => void callTool(message.id, message.name, message.input),
  turn: (message) => void runTurn(message.id, message.turnId, message.maxSteps),
  abort: (message) => running.get(message.id)?.abort(),
  script: (message) => void runScript(message.source),
  'script-call-result': (message) => {
    const resolve = scriptCalls.get(message.id);
    scriptCalls.delete(message.id);
    resolve?.(message.result);
  },
  'script-abort': () => scriptAbort?.abort(),
  'turn-op-result': (message) => {
    const waiter = pendingOps.get(message.opId);
    pendingOps.delete(message.opId);
    if (message.error === undefined) waiter?.resolve(message.value);
    else waiter?.reject(new Error(message.error));
  },
};

process.on('message', (message) => {
  const handler = Object.hasOwn(HANDLERS, message?.type) ? HANDLERS[message.type] : undefined;
  handler?.(message);
});

process.on('disconnect', () => process.exit(0));
send({ type: 'ready' });
