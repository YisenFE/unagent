import type { PluginEntry, SessionEvent, ToolDefinition } from '@unagent/contracts';
import { createKernel, type Kernel, type Session } from '@unagent/kernel';
import { MemorySessionStore, testProfile, type ApprovalScript, type FakeModel } from '@unagent/testkit';

/** One check of a contract; throws when the implementation does not conform. */
export interface ConformanceCase {
  name: string;
  run(): Promise<void>;
}

export interface Rig {
  kernel: Kernel;
  session: Session;
  store: MemorySessionStore;
}

export interface RigOptions {
  model: FakeModel;
  tools?: ToolDefinition[];
  approver?: ApprovalScript;
  store?: MemorySessionStore;
  plugins: PluginEntry[];
  /** Names of default plugins to leave out because `plugins` replaces them. */
  replaces?: string[];
}

/** A kernel on the test profile with the implementation under test, and one fresh session. */
export const rig = async (options: RigOptions): Promise<Rig> => {
  const store = options.store ?? new MemorySessionStore();
  const { plugins } = testProfile({ model: options.model, tools: options.tools ?? [], approver: options.approver, store });
  const kept = plugins.filter((entry) => !(options.replaces ?? []).includes(entry.plugin.name));
  const kernel = await createKernel({ plugins: [...kept, ...options.plugins] });
  return { kernel, session: await kernel.sessions.create({ cwd: '/w' }), store };
};

/** Runs `body` with a rig and always disposes the kernel. */
export const withRig = async (options: RigOptions, body: (rig: Rig) => Promise<void>): Promise<void> => {
  const made = await rig(options);
  try {
    await body(made);
  } finally {
    await made.kernel.dispose();
  }
};

export const until = async (check: () => boolean, what: string, timeoutMs = 3_000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
};

export const outcomes = (events: readonly SessionEvent[]) =>
  events.flatMap((event) => (event.type === 'turn/completed' ? [event.outcome] : []));

export const toolResults = (events: readonly SessionEvent[]) =>
  events.flatMap((event) => (event.type === 'tool/result' ? [event] : []));

/** Every issued call has exactly one result, every turn closes once, and seq has no gaps. */
export const assertLogConsistent = (events: readonly SessionEvent[]): void => {
  const issued = events.flatMap((event) => (event.type === 'model/message' ? event.message.toolCalls.map((call) => call.id) : []));
  const results = toolResults(events).map((event) => event.callId);
  if (JSON.stringify([...issued].sort()) !== JSON.stringify([...results].sort())) {
    throw new Error(`tool calls ${JSON.stringify(issued)} do not match results ${JSON.stringify(results)}`);
  }
  const started = events.filter((event) => event.type === 'turn/started').length;
  if (outcomes(events).length !== started) throw new Error(`${started} turns started but ${outcomes(events).length} completed`);
  events.forEach((event, index) => {
    if (event.seq !== index + 1) throw new Error(`event ${index} has seq ${event.seq}`);
  });
};
