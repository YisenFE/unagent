import type { AgentRef, SessionEvent, SessionId } from '@unagent/contracts';
import { describeSubagent, renderEvent } from './render.ts';
import type { Screen } from './screen.ts';
import type { Style } from './style.ts';
import { sanitize } from './text.ts';

/** Lines kept per view; older ones are dropped. */
const MAX_LINES = 3_000;

export type ViewId = 'main' | SessionId;

/** An agent's own event as its view shows it: everything, with where each input came from. */
export const renderAgentEvent = (event: SessionEvent, style: Style): string | null => {
  if (event.type === 'input/accepted') {
    const from = event.source === 'peer' ? 'team' : event.source === 'parent' ? 'task' : event.source;
    return `\n${style.cyan('❯')} ${style.dim(`[${from}]`)} ${style.bold(sanitize(event.text))}`;
  }
  return renderEvent(event, false, style);
};

/**
 * What the transcript area shows: the main session, or one agent's own
 * transcript. Each view keeps its lines, so switching redraws the screen
 * from them; an agent's history is fetched the first time it is shown.
 */
export class ViewManager {
  current: ViewId = 'main';
  private readonly screen: Screen;
  private readonly style: Style;
  private readonly history: (id: SessionId) => Promise<SessionEvent[]>;
  private readonly lines = new Map<ViewId, string[]>([['main', []]]);
  /** Lines of agents whose history is not fetched yet, with their seq, so none are lost while it loads. */
  private readonly pending = new Map<SessionId, { seq: number; line: string }[]>();
  private readonly lastSeq = new Map<SessionId, number>();
  private readonly loaded = new Set<SessionId>();
  private readonly refs = new Map<SessionId, AgentRef>();

  constructor(screen: Screen, style: Style, history: (id: SessionId) => Promise<SessionEvent[]>) {
    this.screen = screen;
    this.style = style;
    this.history = history;
  }

  get onMain(): boolean {
    return this.current === 'main';
  }

  /** A line of the main view: `shown` goes on screen when main is shown, `kept` (default `shown`) into its history. */
  print(shown: string | null, kept: string | null = shown): void {
    if (kept !== null) this.record('main', kept);
    if (this.current !== 'main') return;
    if (shown === null) this.screen.refresh();
    else this.screen.print(shown);
  }

  /** Several finalized rows at once (a markdown block), committed in a single frame. */
  commitRows(rows: readonly string[]): void {
    if (rows.length === 0) return;
    for (const row of rows) this.record('main', row);
    if (this.current === 'main') this.screen.printRows(rows);
  }

  agentEvent(ref: AgentRef, event: SessionEvent): void {
    this.refs.set(ref.sessionId, ref);
    if (event.seq <= (this.lastSeq.get(ref.sessionId) ?? 0)) return;
    this.lastSeq.set(ref.sessionId, event.seq);
    const line = renderAgentEvent(event, this.style);
    if (line === null) return;
    if (!this.loaded.has(ref.sessionId)) {
      const pending = this.pending.get(ref.sessionId) ?? [];
      pending.push({ seq: event.seq, line });
      this.pending.set(ref.sessionId, pending.slice(-MAX_LINES));
      return;
    }
    this.record(ref.sessionId, line);
    if (this.current === ref.sessionId) this.screen.print(line);
  }

  async show(view: ViewId, ref?: AgentRef): Promise<void> {
    if (ref !== undefined) this.refs.set(ref.sessionId, ref);
    if (view === this.current) return;
    if (view !== 'main' && !this.loaded.has(view)) await this.load(view);
    this.current = view;
    this.screen.replace([this.header(view), ...(this.lines.get(view) ?? [])]);
  }

  /** An agent that closes while shown hands the screen back to main. */
  closed(ref: AgentRef): void {
    if (this.current === ref.sessionId) void this.show('main');
    this.lines.delete(ref.sessionId);
    this.pending.delete(ref.sessionId);
    this.loaded.delete(ref.sessionId);
    this.lastSeq.delete(ref.sessionId);
  }

  private async load(id: SessionId): Promise<void> {
    const events = await this.history(id);
    const last = events.at(-1)?.seq ?? 0;
    const lines = events.map((event) => renderAgentEvent(event, this.style)).filter((line): line is string => line !== null);
    for (const entry of this.pending.get(id) ?? []) if (entry.seq > last) lines.push(entry.line);
    this.pending.delete(id);
    this.lines.set(id, lines.slice(-MAX_LINES));
    this.lastSeq.set(id, Math.max(last, this.lastSeq.get(id) ?? 0));
    this.loaded.add(id);
  }

  private header(view: ViewId): string {
    if (view === 'main') return this.style.dim('── main ──');
    const ref = this.refs.get(view);
    const who = ref === undefined ? `agent ${view.slice(0, 8)}` : describeSubagent(ref);
    return this.style.magenta(`── ${who} · its own transcript · ↓ on an empty line, then Enter on main to go back ──`);
  }

  private record(view: ViewId, line: string): void {
    const lines = this.lines.get(view) ?? [];
    lines.push(line);
    if (lines.length > MAX_LINES) lines.splice(0, lines.length - MAX_LINES);
    this.lines.set(view, lines);
  }
}
