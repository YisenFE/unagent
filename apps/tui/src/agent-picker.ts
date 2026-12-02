import type { SessionId } from '@unagent/contracts';
import { AGENT_TABS, AGENT_WINDOW, tabEntries, type AgentTab, type SubagentEntry } from './subagents.ts';
import type { ViewId } from './views.ts';

/**
 * Selection in the agent panel. Row 0 is main; rows 1..n are the agents of the
 * active tab, in panel order. `offset` is the first agent row of that tab in
 * view. Switching tabs keeps the same selection where it fits and clamps it to
 * the new tab's list.
 */
export class AgentPicker {
  active = false;
  selected = 0;
  offset = 0;
  tab: AgentTab = 'subagents';

  /** The agents Up/Down can reach: the active tab's, in panel order. */
  rows(entries: readonly SubagentEntry[]): SubagentEntry[] {
    return tabEntries(entries, this.tab);
  }

  /** The other tab; the only one Left/Right can go to. */
  private get other(): AgentTab {
    return AGENT_TABS.find((tab) => tab !== this.tab) ?? 'subagents';
  }

  open(entries: readonly SubagentEntry[], current: ViewId): void {
    this.active = true;
    // Open on a tab that has agents: the one chosen last time when it is not empty.
    if (this.rows(entries).length === 0 && tabEntries(entries, this.other).length > 0) this.tab = this.other;
    // From main, the first agent; from an agent, main, so going back is one Enter.
    this.selected = current === 'main' ? Math.min(1, this.rows(entries).length) : 0;
    this.offset = 0;
    this.follow(this.rows(entries).length);
  }

  close(): void {
    this.active = false;
  }

  /** Left/Right while the picker is open: the other tab, with the selection clamped to its list. */
  switchTab(delta: 1 | -1, entries: readonly SubagentEntry[]): void {
    const at = AGENT_TABS.indexOf(this.tab);
    const next = AGENT_TABS[(((at + delta) % AGENT_TABS.length) + AGENT_TABS.length) % AGENT_TABS.length];
    if (next !== undefined) this.tab = next;
    this.clamp(this.rows(entries).length);
  }

  move(delta: 1 | -1, entries: readonly SubagentEntry[]): void {
    const count = this.rows(entries).length;
    this.selected = Math.min(Math.max(0, this.selected + delta), count);
    this.follow(count);
  }

  /** Keeps the selection and the window valid after agents open or close. */
  sync(entries: readonly SubagentEntry[]): void {
    // No agents at all closes the picker; an empty tab stays open so the panel can say so.
    if (entries.length === 0) this.active = false;
    this.clamp(this.rows(entries).length);
  }

  choice(entries: readonly SubagentEntry[]): { view: ViewId; entry: SubagentEntry | null } {
    const entry = this.selected === 0 ? undefined : this.rows(entries)[this.selected - 1];
    return entry === undefined ? { view: 'main', entry: null } : { view: entry.ref.sessionId as SessionId, entry };
  }

  private clamp(count: number): void {
    this.selected = Math.min(Math.max(0, this.selected), count);
    this.offset = Math.min(Math.max(0, this.offset), Math.max(0, count - AGENT_WINDOW));
    this.follow(count);
  }

  private follow(count: number): void {
    const agent = this.selected - 1;
    if (agent < 0) return;
    if (agent < this.offset) this.offset = agent;
    else if (agent >= this.offset + AGENT_WINDOW) this.offset = agent - AGENT_WINDOW + 1;
    this.offset = Math.min(this.offset, Math.max(0, count - AGENT_WINDOW));
  }
}
