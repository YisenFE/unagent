import { AgentPicker } from './agent-picker.ts';
import type { SubagentFeed } from './subagent-feed.ts';
import { agentCounts, type PanelState } from './subagents.ts';
import type { ViewManager } from './views.ts';

export type PickerAction = 'up' | 'down' | 'left' | 'right' | 'enter' | 'escape';

/**
 * Keyboard switching between the main view and an agent's own view: Down on
 * an empty input opens the agent panel's picker, Up/Down choose, Left/Right
 * switch between the subagents and the agents tabs, Enter shows.
 */
export class AgentNavigator {
  private readonly picker = new AgentPicker();
  private readonly views: ViewManager;
  private readonly feed: SubagentFeed;
  private readonly refresh: () => void;
  private readonly fail: (message: string) => void;

  constructor(views: ViewManager, feed: SubagentFeed, refresh: () => void, fail: (message: string) => void) {
    this.views = views;
    this.feed = feed;
    this.refresh = refresh;
    this.fail = fail;
  }

  get active(): boolean {
    return this.picker.active;
  }

  panel(): PanelState {
    const entries = this.feed.entries();
    this.picker.sync(entries);
    return {
      active: this.picker.active, selected: this.picker.selected, offset: this.picker.offset,
      current: this.views.current, tab: this.picker.tab, counts: agentCounts(entries),
    };
  }

  /** Opens the picker when the input is empty and there is somewhere to go; false lets Down do its usual thing. */
  tryOpen(text: string): boolean {
    if (text !== '' || (this.feed.entries().length === 0 && this.views.onMain)) return false;
    this.picker.open(this.feed.entries(), this.views.current);
    this.refresh();
    return true;
  }

  act(action: PickerAction): void {
    const entries = this.feed.entries();
    if (action === 'escape') this.picker.close();
    else if (action === 'left' || action === 'right') this.picker.switchTab(action === 'right' ? 1 : -1, entries);
    else if (action === 'up' || action === 'down') this.picker.move(action === 'up' ? -1 : 1, entries);
    else {
      const { view, entry } = this.picker.choice(entries);
      this.picker.close();
      this.views.show(view, entry?.ref).catch((error: unknown) => this.fail(`could not show that agent: ${error instanceof Error ? error.message : String(error)}`));
    }
    this.refresh();
  }
}
