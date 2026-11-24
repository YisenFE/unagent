import {
  HarnessError,
  MAX_SUBAGENT_DEPTH,
  type CallId,
  type ChildInfo,
  type ChildSession,
  type SessionId,
  type SpawnHandle,
  type SubagentRef,
  type SubagentSpec,
} from '@unagent/contracts';
import type { Composition, PreparedCatalog } from './catalog.ts';
import type { Session } from './session.ts';

const violation = (message: string): HarnessError => new HarnessError('contract_violation', message);
const NAME = /^[a-z][a-z0-9-]{0,31}$/;

export interface ChildPlan {
  task: string;
  name: string;
  tools: string[];
  cwd: string;
  depth: number;
  /** Catalog entries the child runs with; null runs it on its parent's profile. */
  composition: Composition | null;
}

/**
 * Checks a spawn request against the parent. Tools may only narrow, except
 * those a catalog composition adds (`composition`, `added`). `taken` are names of open siblings.
 */
export const planChild = async (
  parent: Session, spec: SubagentSpec, taken: ReadonlySet<string>, composition: Composition | null = null, added: readonly string[] = [],
): Promise<ChildPlan> => {
  const depth = parent.depth + 1;
  if (depth > MAX_SUBAGENT_DEPTH) throw violation(`subagents may nest at most ${MAX_SUBAGENT_DEPTH} levels deep`);
  if (typeof spec.task !== 'string' || spec.task.trim() === '') throw violation('a subagent needs a non-empty task');
  const name = childName(spec.name, taken);
  const tools = childTools(spec.tools, [...parent.toolNames(), ...added]);
  // The parent's workspace rejects paths outside it, so a child can never leave the parent's directory.
  const cwd = await parent.resolvePath(spec.cwd ?? '.');
  return { task: spec.task, name, tools, cwd, depth, composition };
};

const childName = (requested: string | undefined, taken: ReadonlySet<string>): string => {
  let name = requested;
  if (name === undefined) for (let n = 1; name === undefined || taken.has(name); n += 1) name = `agent-${n}`;
  if (!NAME.test(name)) throw violation(`subagent name "${name}" must be lowercase letters, digits and dashes`);
  if (taken.has(name)) throw violation(`a subagent named "${name}" is already open; close it or pick another name`);
  return name;
};

/** Requested tools, or all available ones; each must be the parent's or one the composition adds. */
const childTools = (requested: unknown, available: readonly string[]): string[] => {
  const tools = requested ?? available;
  if (!Array.isArray(tools) || tools.some((tool) => typeof tool !== 'string')) throw violation('subagent tools must be a list of tool names');
  const extra = (tools as string[]).filter((tool) => !available.includes(tool));
  if (extra.length > 0) throw violation(`a subagent cannot use tools that neither its parent nor its profile has: ${extra.join(', ')}`);
  return [...new Set(tools as string[])];
};

/** The answer of one turn: the text of its last complete model message. */
const answerOf = (child: Session, turnId: string): string => {
  let answer = '';
  for (const event of child.log.events) {
    if (event.type === 'model/message' && event.turnId === turnId && !event.partial) answer = event.message.text;
  }
  return answer;
};

const busy = new WeakSet<Session>();

/**
 * Submits one task to a child and resolves with the answer of the turn that
 * consumed it. `signal` interrupts that turn (the parent's call was interrupted).
 * The input id is taken from the log: turn/started is appended while `submit`
 * is still running, so the id `submit` returns would arrive too late.
 */
export const runTask = (child: Session, task: string, signal: AbortSignal): Promise<string> =>
  new Promise<string>((resolve, reject) => {
    const name = child.subagentName() ?? child.id;
    if (busy.has(child) || child.state === 'running') {
      reject(violation(`subagent ${name} is still working on a task`));
      return;
    }
    busy.add(child);
    let inputId: string | undefined;
    let turnId: string | undefined;
    const interrupt = (): void => void child.interrupt();
    const done = (): void => {
      busy.delete(child);
      unsubscribe();
      signal.removeEventListener('abort', interrupt);
    };
    const unsubscribe = child.log.subscribe((event) => {
      if (event.type === 'input/accepted' && inputId === undefined && event.source === 'parent') inputId = event.inputId;
      else if (event.type === 'turn/started' && inputId !== undefined && (event.inputIds as string[]).includes(inputId)) turnId = event.turnId;
      else if (event.type === 'session/closed') {
        done();
        reject(violation(`subagent ${name} was closed: ${event.reason}`));
      } else if (event.type === 'turn/completed' && event.turnId === turnId) {
        done();
        if (event.outcome.status === 'completed') resolve(answerOf(child, event.turnId));
        else reject(violation(`subagent ${name} ended ${event.outcome.status}${event.outcome.status === 'failed' ? `: ${event.outcome.error}` : ''}`));
      }
    });
    if (signal.aborted) interrupt();
    else signal.addEventListener('abort', interrupt, { once: true });
    child.submit(task, 'parent').catch((error: unknown) => {
      done();
      reject(error);
    });
  });

export type TreeChange = { type: 'opened' | 'closed'; ref: SubagentRef };

interface Node {
  session: Session;
  ref: SubagentRef | null;
  children: Map<string, Node>;
}

export interface TreeDeps {
  /** Creates and starts a child session; the tree registers it through `register`. */
  openChild(parent: Session, callId: CallId, plan: ChildPlan): Promise<Session>;
  /** The operator's catalog a child may be composed from. */
  catalog: PreparedCatalog;
}

/**
 * Open subagents per session. A subagent stays open after answering until
 * its parent closes it, the parent itself closes, or the daemon stops.
 */
export class SubagentTree {
  private readonly nodes = new Map<SessionId, Node>();
  private readonly listeners = new Set<(change: TreeChange) => void>();
  private readonly deps: TreeDeps;

  constructor(deps: TreeDeps) {
    this.deps = deps;
  }

  register(session: Session, ref: SubagentRef | null): void {
    this.nodes.set(session.id, { session, ref, children: new Map() });
    if (ref === null) return;
    this.nodes.get(ref.parentId)?.children.set(ref.name, this.nodes.get(session.id) as Node);
    this.emit({ type: 'opened', ref });
  }

  refOf(id: SessionId): SubagentRef | null {
    return this.nodes.get(id)?.ref ?? null;
  }

  /** Open subagents below `id`, at any depth, parents before their children. */
  descendants(id: SessionId): SubagentRef[] {
    const out: SubagentRef[] = [];
    for (const child of this.nodes.get(id)?.children.values() ?? []) {
      if (child.ref !== null) out.push(child.ref, ...this.descendants(child.session.id));
    }
    return out;
  }

  /** True when `id` is `ancestor` or opened (directly or not) by it. */
  isUnder(id: SessionId, ancestor: SessionId): boolean {
    for (let ref = this.refOf(id); ref !== null; ref = this.refOf(ref.parentId)) if (ref.parentId === ancestor) return true;
    return false;
  }

  session(id: SessionId): Session | undefined {
    return this.nodes.get(id)?.session;
  }

  onChange(listener: (change: TreeChange) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** The SpawnHandle given to one call of a delegation tool; it only reaches that session's children. */
  handle(parent: Session, callId: CallId, signal: AbortSignal): SpawnHandle {
    return {
      spawn: (spec) => this.spawn(parent, callId, spec, signal),
      list: () => this.list(parent.id),
      get: (nameOrId) => this.child(parent.id, nameOrId, signal),
      catalog: () => this.deps.catalog.view,
    };
  }

  /** Closes a session's open subagents first, deepest first, then the session if it is a subagent itself. */
  async close(id: SessionId, by: string, reason: string): Promise<void> {
    const node = this.nodes.get(id);
    if (node === undefined) return;
    for (const child of [...node.children.values()]) await this.close(child.session.id, by, reason);
    this.nodes.delete(id);
    if (node.ref === null) return;
    this.nodes.get(node.ref.parentId)?.children.delete(node.ref.name);
    await node.session.closeAsSubagent(by, reason);
    this.emit({ type: 'closed', ref: node.ref });
  }

  private async spawn(parent: Session, callId: CallId, spec: SubagentSpec, signal: AbortSignal): Promise<ChildSession> {
    const taken = new Set(this.nodes.get(parent.id)?.children.keys() ?? []);
    const { catalog } = this.deps;
    const composition = spec.profile === undefined ? null : catalog.resolve(spec.profile);
    const plan = await planChild(parent, spec, taken, composition, composition === null ? [] : catalog.toolsOf(composition));
    const child = await this.deps.openChild(parent, callId, plan);
    const handle = this.wrap(child, signal);
    const first = runTask(child, plan.task, signal);
    first.catch(() => undefined);
    return { ...handle, result: () => first };
  }

  private list(parentId: SessionId): ChildInfo[] {
    return [...(this.nodes.get(parentId)?.children.values() ?? [])].map((node) => ({
      sessionId: node.session.id,
      name: node.ref?.name ?? '',
      state: node.session.state === 'running' ? 'running' : 'idle',
    }));
  }

  private child(parentId: SessionId, nameOrId: string, signal: AbortSignal): ChildSession {
    const children = [...(this.nodes.get(parentId)?.children.values() ?? [])];
    const node = children.find((entry) => entry.ref?.name === nameOrId || entry.session.id === nameOrId);
    if (node === undefined) {
      const open = children.map((entry) => entry.ref?.name).filter((name) => name !== undefined);
      throw violation(`no open subagent "${nameOrId}"${open.length === 0 ? '' : `; open: ${open.join(', ')}`}`);
    }
    return this.wrap(node.session, signal);
  }

  private wrap(child: Session, signal: AbortSignal): ChildSession {
    const name = child.subagentName() ?? child.id;
    return {
      sessionId: child.id,
      name,
      result: () => Promise.reject(violation(`subagent ${name} has no pending first answer; use send`)),
      send: (task) => runTask(child, task, signal),
      close: (reason = 'closed by its parent') => this.close(child.id, 'parent', reason),
    };
  }

  private emit(change: TreeChange): void {
    for (const listener of this.listeners) {
      try {
        listener(change);
      } catch {
        // A broken observer must not break spawning or closing.
      }
    }
  }
}
