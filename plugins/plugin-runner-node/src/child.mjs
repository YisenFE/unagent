// Runs one model-written plugin. Started by runner.ts under the Node permission
// model (no file, child process, worker or addon access) inside the OS sandbox
// (no network, no writes). It talks to the daemon only over the IPC channel.

const send = (message) => process.send(message);
const describe = (error) => (error instanceof Error ? error.message : String(error));

let plugin;
let kind;
/** Open tool calls and turns, by id: their abort controllers. */
const running = new Map();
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

const runTurn = async (id, turnId) => {
  if (kind !== 'loop') return send({ type: 'turn-done', id, error: 'this plugin is not a loop' });
  const controller = new AbortController();
  running.set(id, controller);
  const handle = Object.freeze({
    turnId,
    signal: controller.signal,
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

process.on('message', (message) => {
  switch (message?.type) {
    case 'load':
      load(message.source, message.kind).then((tools) => send({ type: 'loaded', tools }), (error) => send({ type: 'load-failed', error: describe(error) }));
      break;
    case 'call':
      void callTool(message.id, message.name, message.input);
      break;
    case 'turn':
      void runTurn(message.id, message.turnId);
      break;
    case 'abort':
      running.get(message.id)?.abort();
      break;
    case 'turn-op-result': {
      const waiter = pendingOps.get(message.opId);
      pendingOps.delete(message.opId);
      if (message.error === undefined) waiter?.resolve(message.value);
      else waiter?.reject(new Error(message.error));
      break;
    }
    default:
      break;
  }
});

process.on('disconnect', () => process.exit(0));
send({ type: 'ready' });
