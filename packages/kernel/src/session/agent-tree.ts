import {
  AGENT_LAUNCH_TOOL_NAMES,
  HarnessError,
  MAIN_AGENT,
  MAX_AGENT_DEPTH,
  MAX_TEAM_AGENTS,
  type AgentKind,
  type AgentRef,
  type AgentSpec,
  type CallId,
  type InputMode,
  type ChildInfo,
  type ChildSession,
  type JsonValue,
  type SessionId,
  type SpawnHandle,
  type SubagentSpec,
  type TeamMember,
} from '@unagent/contracts';
import type { Composition, PreparedCatalog } from './catalog.ts';
import type { Session } from './session.ts';
import { runTask } from './agent-task.ts';
import { Team } from './team.ts';

const violation = (message: string): HarnessError => new HarnessError('contract_violation', message);
const NAME = /^[a-z][a-z0-9-]{0,31}$/;
const LAUNCH_TOOL_NAMES = new Set<string>(AGENT_LAUNCH_TOOL_NAMES);

export interface ChildPlan {
  task: string;
  name: string;
  tools: string[];
  cwd: string;
  depth: number;
  kind: AgentKind;
  /** Catalog entries the child runs with: its launcher's for a subagent, its own for an agent; null is the default profile. */
  composition: Composition | null;
}

/**
 * Checks a start request against the launcher. `available` are the tools the
 * child may pick from: the launcher's for a subagent, the default profile's
 * plus the composition's for an agent. `taken` are names used in the team.
 */
export const planChild = async (
  parent: Session, spec: SubagentSpec, taken: ReadonlySet<string>, composition: Composition | null = null, available?: readonly string[], kind: AgentKind = 'subagent',
  reserve: (name: string) => void = () => undefined,
): Promise<ChildPlan> => {
  const depth = parent.depth + 1;
  if (depth > MAX_AGENT_DEPTH) throw violation(`agents may nest at most ${MAX_AGENT_DEPTH} levels deep`);
  if (typeof spec.task !== 'string' || spec.task.trim() === '') throw violation('an agent needs a non-empty task');
  const pool = available ?? parent.toolNames();
  const inheritedTools = withWorkflowTools(parent, childTools(spec.tools, pool, kind), pool);
  // A depth-cap leaf cannot launch another tier; omit the tools so the model,
  // direct calls and scripts all see one consistent restricted registry.
  const tools = depth === MAX_AGENT_DEPTH ? inheritedTools.filter((name) => !LAUNCH_TOOL_NAMES.has(name)) : inheritedTools;
  const name = childName(spec.name, taken);
  // Reserved before the first await, so agents started in parallel never pick the same name.
  reserve(name);
  // The parent's workspace rejects paths outside it, so a child can never leave the parent's directory.
  const cwd = await parent.resolvePath(spec.cwd ?? '.');
  return { task: spec.task, name, tools, cwd, depth, kind, composition };
};

/**
 * In workflow mode a child must be able to orchestrate too, so run_script is
 * added to the tools it was given when the launcher may hand it out. It only
 * runs the child's own tools, so this never widens what the child can do.
 */
const withWorkflowTools = (parent: Session, tools: string[], available: readonly string[]): string[] =>
  parent.workflowMode?.() === true && available.includes('run_script') && !tools.includes('run_script') ? [...tools, 'run_script'] : tools;

/** The mode a launcher's task carries: workflow while the launcher's own turn is one. */
const modeOf = (parent: Session): InputMode | undefined => (parent.workflowMode?.() === true ? 'workflow' : undefined);

const childName = (requested: string | undefined, taken: ReadonlySet<string>): string => {
  let name = requested;
  if (name === undefined) for (let n = 1; name === undefined || taken.has(name); n += 1) name = `agent-${n}`;
  if (!NAME.test(name) || name === MAIN_AGENT) throw violation(`agent name "${name}" must be lowercase letters, digits and dashes, and not "${MAIN_AGENT}"`);
  if (taken.has(name)) throw violation(`the name "${name}" is already used in this team; names are never reused, pick another`);
  return name;
};

/** Requested tools, or all available ones; each must be one of `available`. */
const childTools = (requested: unknown, available: readonly string[], kind: AgentKind): string[] => {
  const tools = requested ?? available;
  if (!Array.isArray(tools) || tools.some((tool) => typeof tool !== 'string')) throw violation('agent tools must be a list of tool names');
  const extra = (tools as string[]).filter((tool) => !available.includes(tool));
  if (extra.length > 0) {
    throw violation(kind === 'subagent'
      ? `a subagent cannot use tools that neither its parent nor its profile has: ${extra.join(', ')}`
      : `this agent's profile does not give these tools: ${extra.join(', ')}`);
  }
  return [...new Set(tools as string[])];
};

export type TreeChange = { type: 'opened' | 'closed'; ref: AgentRef };

interface Node {
  session: Session;
  ref: AgentRef | null;
  children: Map<string, Node>;
}

export interface TreeDeps {
  /** Creates and starts a child session; the tree registers it through `register`. */
  openChild(parent: Session, callId: CallId, plan: ChildPlan): Promise<Session>;
  /** The operator's catalog a child may be composed from. */
  catalog: PreparedCatalog;
  /** What a session runs with; a subagent gets the same. */
  compositionOf(id: SessionId): Composition | null;
  /** Tools of the default profile, the base of every composed agent. */
  baseTools(): string[];
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/**
 * The agents of each team: a top-level session ("main") and every agent below
 * it. An agent stays open after answering until its launcher closes it, the
 * launcher itself closes, or the daemon stops.
 */
export class AgentTree {
  private readonly nodes = new Map<SessionId, Node>();
  private readonly listeners = new Set<(change: TreeChange) => void>();
  /** Names ever used per team; never reused, so the team board and channels stay unambiguous. */
  private readonly used = new Map<SessionId, Set<string>>();
  private readonly teams = new Map<SessionId, Team>();
  /** Agents being started per team: counted against the team size before they are registered. */
  private readonly starting = new Map<SessionId, number>();
  /** Sessions whose close is under way; the node stays registered until its 'closed' change is out. */
  private readonly closing = new Set<SessionId>();
  private readonly deps: TreeDeps;

  constructor(deps: TreeDeps) {
    this.deps = deps;
  }

  register(session: Session, ref: AgentRef | null): void {
    this.nodes.set(session.id, { session, ref, children: new Map() });
    if (ref === null) return;
    this.nodes.get(ref.parentId)?.children.set(ref.name, this.nodes.get(session.id) as Node);
    this.usedNames(this.rootOf(session.id)).add(ref.name);
    this.emit({ type: 'opened', ref });
  }

  refOf(id: SessionId): AgentRef | null {
    return this.nodes.get(id)?.ref ?? null;
  }

  /** Open agents below `id`, at any depth, parents before their children. */
  descendants(id: SessionId): AgentRef[] {
    const out: AgentRef[] = [];
    for (const child of this.nodes.get(id)?.children.values() ?? []) {
      if (child.ref !== null) out.push(child.ref, ...this.descendants(child.session.id));
    }
    return out;
  }

  /** True when `id` was opened (directly or not) by `ancestor`. */
  isUnder(id: SessionId, ancestor: SessionId): boolean {
    for (let ref = this.refOf(id); ref !== null; ref = this.refOf(ref.parentId)) if (ref.parentId === ancestor) return true;
    return false;
  }

  session(id: SessionId): Session | undefined {
    return this.nodes.get(id)?.session;
  }

  /** Operator direct-command channel to an open descendant; delivery reuses the child FIFO inbox. */
  async sendToChild(rootId: SessionId, agentId: SessionId, text: string) {
    const closing = this.closing.has(agentId);
    const agent = !closing && this.isUnder(agentId, rootId) ? this.session(agentId) : undefined;
    if (agent === undefined) {
      throw new HarnessError(closing ? 'session_closed' : 'session_not_found', `agent ${agentId} is not an open descendant of session ${rootId}`);
    }
    return agent.submit(text, 'local');
  }

  onChange(listener: (change: TreeChange) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** The SpawnHandle given to one call of a team tool; `args` is that call's approved input. */
  handle(parent: Session, callId: CallId, signal: AbortSignal, args: JsonValue = null): SpawnHandle {
    const team = (): ReturnType<Team['handleFor']> => this.team(this.rootOf(parent.id)).handleFor(this.nameOf(parent.id));
    const handle: SpawnHandle = {
      spawn: (spec) => this.spawn(parent, callId, spec, signal),
      start: (spec) => this.start(parent, callId, spec, signal, args),
      list: () => this.list(parent.id),
      get: (nameOrId) => this.child(parent.id, nameOrId, signal),
      catalog: () => parent.catalog.view,
      team: undefined as never,
    };
    // Built on first use: most calls never touch the board.
    Object.defineProperty(handle, 'team', { get: team, enumerable: true });
    return handle;
  }

  /** Closes a session's open agents first, deepest first, then the session if it is an agent itself. */
  async close(id: SessionId, by: string, reason: string): Promise<void> {
    const node = this.nodes.get(id);
    if (node === undefined || this.closing.has(id)) return;
    // The node leaves the tree only once its 'closed' change is out, so observers can still
    // resolve the closing agent's ancestry (refOf/isUnder); this flag keeps that window
    // from letting a re-entrant close emit the same change twice.
    this.closing.add(id);
    try {
      for (const child of [...node.children.values()]) await this.close(child.session.id, by, reason);
      if (node.ref === null) {
        this.used.delete(id);
        this.teams.delete(id);
        return;
      }
      this.nodes.get(node.ref.parentId)?.children.delete(node.ref.name);
      await node.session.closeAsSubagent(by, reason);
      this.emit({ type: 'closed', ref: node.ref });
    } finally {
      this.closing.delete(id);
      this.nodes.delete(id);
    }
  }

  rootOf(id: SessionId): SessionId {
    let current = id;
    for (let ref = this.refOf(current); ref !== null; ref = this.refOf(current)) current = ref.parentId;
    return current;
  }

  private nameOf(id: SessionId): string {
    return this.refOf(id)?.name ?? MAIN_AGENT;
  }

  private usedNames(root: SessionId): Set<string> {
    let names = this.used.get(root);
    if (names === undefined) {
      names = new Set();
      this.used.set(root, names);
    }
    return names;
  }

  private idOf(root: SessionId, name: string): SessionId | null {
    if (name === MAIN_AGENT) return root;
    return this.descendants(root).find((ref) => ref.name === name)?.sessionId ?? null;
  }

  private team(root: SessionId): Team {
    let team = this.teams.get(root);
    if (team !== undefined) return team;
    const session = this.nodes.get(root)?.session;
    if (session === undefined) throw violation('this session has no team');
    team = new Team({
      append: (draft) => session.log.append(draft),
      members: () => this.members(root),
      within: (name, ancestor) => {
        const id = this.idOf(root, name);
        const top = this.idOf(root, ancestor);
        return id !== null && top !== null && (id === top || this.isUnder(id, top));
      },
      deliver: (name, text) => {
        const id = this.idOf(root, name);
        const target = id === null ? undefined : this.nodes.get(id)?.session;
        if (target !== undefined && target.state !== 'closed') void target.submit(text, 'peer').catch(() => undefined);
      },
    }, session.log.events);
    this.teams.set(root, team);
    return team;
  }

  private members(root: SessionId): TeamMember[] {
    const state = (id: SessionId): 'idle' | 'running' => (this.nodes.get(id)?.session.state === 'running' ? 'running' : 'idle');
    return [
      { name: MAIN_AGENT, kind: 'main', launcher: null, state: state(root) },
      ...this.descendants(root).map((ref) => ({
        name: ref.name, kind: ref.kind ?? 'subagent', ...(ref.label === undefined ? {} : { label: ref.label }), launcher: this.nameOf(ref.parentId), state: state(ref.sessionId),
      })),
    ];
  }

  /** Holds a team slot until the agent is registered (or fails to start); slots and names are taken before any await. */
  private reserveSlot(parent: Session): { root: SessionId; release: () => void } {
    const root = this.rootOf(parent.id);
    const starting = this.starting.get(root) ?? 0;
    if (this.descendants(root).length + starting >= MAX_TEAM_AGENTS) throw violation(`a team may have at most ${MAX_TEAM_AGENTS} agents open; close one with agent_close first`);
    this.starting.set(root, starting + 1);
    let released = false;
    return {
      root,
      release: () => {
        if (released) return;
        released = true;
        this.starting.set(root, Math.max(0, (this.starting.get(root) ?? 1) - 1));
      },
    };
  }

  /** A subagent: the launcher's model, capabilities and role, and a subset of its tools. */
  private async spawn(parent: Session, callId: CallId, spec: SubagentSpec, signal: AbortSignal): Promise<ChildSession> {
    if ((spec as { profile?: unknown }).profile !== undefined) throw violation('a subagent inherits its launcher; use start_agent to run another composition');
    const slot = this.reserveSlot(parent);
    try {
      const names = this.usedNames(slot.root);
      const plan = await planChild(parent, spec, names, this.deps.compositionOf(parent.id), parent.toolNames(), 'subagent', (name) => names.add(name));
      return await this.launch(parent, callId, plan, signal, slot.release);
    } finally {
      slot.release();
    }
  }

  /** An agent composed from the catalog; widening was approved for this call's input, so the spec must match it. */
  private async start(parent: Session, callId: CallId, spec: AgentSpec, signal: AbortSignal, args: JsonValue): Promise<ChildSession> {
    const approved = (args as { profile?: unknown } | null)?.profile;
    if (spec.profile === undefined || !same(spec.profile, approved)) throw violation('start_agent must run the profile its call was approved for');
    const catalog = parent.catalog;
    const composition = catalog.resolve(spec.profile);
    const slot = this.reserveSlot(parent);
    try {
      const names = this.usedNames(slot.root);
      const plan = await planChild(parent, spec, names, composition, [...this.deps.baseTools(), ...catalog.toolsOf(composition)], 'agent', (name) => names.add(name));
      return await this.launch(parent, callId, plan, signal, slot.release);
    } finally {
      slot.release();
    }
  }

  private async launch(parent: Session, callId: CallId, plan: ChildPlan, signal: AbortSignal, registered: () => void): Promise<ChildSession> {
    const child = await this.deps.openChild(parent, callId, plan);
    // Registered now: it counts as open, so its slot is no longer a reservation.
    registered();
    const handle = this.wrap(child, signal, parent);
    // A task from a launcher in a workflow turn runs as a workflow too.
    const first = runTask(child, plan.task, signal, modeOf(parent));
    first.catch(() => undefined);
    return { ...handle, result: () => first };
  }

  private list(parentId: SessionId): ChildInfo[] {
    return [...(this.nodes.get(parentId)?.children.values() ?? [])].map((node) => ({
      sessionId: node.session.id,
      name: node.ref?.name ?? '',
      kind: node.ref?.kind ?? 'subagent',
      ...(node.ref?.label === undefined ? {} : { label: node.ref.label }),
      state: node.session.state === 'running' ? 'running' : 'idle',
    }));
  }

  private child(parentId: SessionId, nameOrId: string, signal: AbortSignal): ChildSession {
    const children = [...(this.nodes.get(parentId)?.children.values() ?? [])];
    const node = children.find((entry) => entry.ref?.name === nameOrId || entry.session.id === nameOrId);
    if (node === undefined) {
      const open = children.map((entry) => entry.ref?.name).filter((name) => name !== undefined);
      throw violation(`you have no open agent "${nameOrId}"${open.length === 0 ? '' : `; yours: ${open.join(', ')}`}`);
    }
    return this.wrap(node.session, signal, this.nodes.get(parentId)?.session);
  }

  private wrap(child: Session, signal: AbortSignal, parent: Session | undefined): ChildSession {
    const name = child.subagentName() ?? child.id;
    return {
      sessionId: child.id,
      name,
      result: () => Promise.reject(violation(`agent ${name} has no pending first answer; use agent_send`)),
      send: (task) => runTask(child, task, signal, parent === undefined ? undefined : modeOf(parent)),
      close: (reason = 'closed by its launcher') => this.close(child.id, 'parent', reason),
    };
  }

  private emit(change: TreeChange): void {
    for (const listener of this.listeners) {
      try {
        listener(change);
      } catch {
        // A broken observer must not break starting or closing.
      }
    }
  }
}
