import type { SessionId } from '@unagent/contracts';
import type { SubagentEntry } from './subagents.ts';
import type { ViewId } from './views.ts';

/** Agent rows the panel shows at once; more scroll into view. */
export const AGENT_WINDOW = 4;

/**
 * Selection in the agent panel. Row 0 is main; rows 1..n are the agents in
 * panel order. `offset` is the first agent row in view.
 */
export class AgentPicker {
  active = false;
  selected = 0;
  offset = 0;

  open(entries: readonly SubagentEntry[], current: ViewId): void {
    this.active = true;
    // From main, the first agent; from an agent, main, so going back is one Enter.
    this.selected = current === 'main' ? Math.min(1, entries.length) : 0;
    this.follow(entries.length);
  }

  close(): void {
    this.active = false;
  }

  move(delta: 1 | -1, count: number): void {
    this.selected = Math.min(Math.max(0, this.selected + delta), count);
    this.follow(count);
  }

  /** Keeps the selection and the window valid after agents open or close. */
  sync(count: number): void {
    if (count === 0) this.active = false;
    this.selected = Math.min(this.selected, count);
    this.offset = Math.min(this.offset, Math.max(0, count - AGENT_WINDOW));
    this.follow(count);
  }

  choice(entries: readonly SubagentEntry[]): { view: ViewId; entry: SubagentEntry | null } {
    const entry = this.selected === 0 ? undefined : entries[this.selected - 1];
    return entry === undefined ? { view: 'main', entry: null } : { view: entry.ref.sessionId as SessionId, entry };
  }

  private follow(count: number): void {
    const agent = this.selected - 1;
    if (agent < 0) return;
    if (agent < this.offset) this.offset = agent;
    else if (agent >= this.offset + AGENT_WINDOW) this.offset = agent - AGENT_WINDOW + 1;
    this.offset = Math.min(this.offset, Math.max(0, count - AGENT_WINDOW));
  }
}
