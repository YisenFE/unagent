import type { Readable, Writable } from 'node:stream';
import type { CommandInfo, SessionEvent, SessionSnapshot } from '@unagent/contracts';
import { farewellLine } from './header.ts';
import { runStartup } from './startup.ts';
import { CommandMenu, executeSlashCommand, findCommand, parseSlashCommand, performAction, type CommandRunner } from './commands.ts';
import { createCommandRunner } from './command-runner.ts';
import { MenuPanel, PanelController } from './menu-panel.ts';
import { LineInput, RawInput, type InputDriver, type InputHandlers, type MenuAction } from './input.ts';
import type { Layout } from './layout.ts';
import { ApprovalQueue, type PendingApproval } from './approvals.ts';
import { approvalPrompt, renderEvent, renderSnapshot } from './render.ts';
import { Screen } from './screen.ts';
import { SessionClient } from './session-client.ts';
import { Indicators } from './indicators.ts';
import { ReasoningActivity } from './reasoning-activity.ts';
import { createStyle, type Style } from './style.ts';
import { sanitize } from './text.ts';
import { StatusTracker } from './status.ts';
import { SubagentFeed } from './subagent-feed.ts';
import { TeamTracker, renderTeamHighlight } from './team-view.ts';
import { ViewManager } from './views.ts';
import { AgentNavigator } from './agent-nav.ts';
import { ApprovalAnswerer } from './approval-answer.ts';
import { buildView } from './view.ts';
import { compactProgressHandler } from './compact-progress.ts';
import { TextStreamBridge } from './markdown-bridge.ts';
import type { TuiOptions } from './options.ts';

const DOUBLE_PRESS_MS = 1500;
const APPROVAL_PROMPT_DELAY_MS = 150;

const isTty = (stream: Readable | Writable): boolean => (stream as { isTTY?: boolean }).isTTY === true;
const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * Terminal client. Interactive mode owns the keyboard (raw mode) and redraws a
 * bottom region with activity, approvals and the input box; plain mode reads
 * lines and prints text, for pipes and tests.
 */
export class TuiApp {
  readonly client: SessionClient;
  readonly closed: Promise<void>;
  private readonly screen: Screen;
  private readonly style: Style;
  private readonly output: Writable;
  private readonly input: InputDriver;
  private readonly cwd: string;
  /** The approval shown now: the oldest one still open, of this session or of a subagent below it. */
  private approval: PendingApproval | null = null;
  private readonly approvals: ApprovalQueue;
  private readonly status = new StatusTracker();
  private readonly subagents: SubagentFeed;
  private readonly team = new TeamTracker();
  private readonly views: ViewManager;
  private readonly nav: AgentNavigator;
  private readonly answerer: ApprovalAnswerer;
  private readonly menu = new CommandMenu();
  private readonly panel = new MenuPanel();
  private readonly panels: PanelController;
  private running = false;
  /** Whether answer-text deltas have already streamed the final message body. */
  private streamedText = false;
  /** Markdown-aware answer streaming onto the screen. */
  private readonly textStream: TextStreamBridge;
  private readonly indicators: Indicators;
  private readonly reasoningActivity: ReasoningActivity;
  private lastCtrlC = 0;
  private isClosed = false;
  private closedResolve: (() => void) | undefined;

  constructor(options: TuiOptions) {
    const interactive = options.interactive ?? (isTty(options.input) && isTty(options.output));
    this.cwd = options.cwd;
    this.output = options.output;
    this.closed = new Promise((resolve) => (this.closedResolve = resolve));
    this.style = createStyle(options.color ?? (interactive && process.env.NO_COLOR === undefined));
    const columns = options.columns ?? (() => (options.output as { columns?: number }).columns ?? 80);
    this.screen = new Screen(options.output, interactive, columns);
    this.indicators = new Indicators(() => this.screen.refresh());
    this.reasoningActivity = new ReasoningActivity(this.indicators);
    this.approvals = new ApprovalQueue(APPROVAL_PROMPT_DELAY_MS, (item) => this.showApproval(item), () => {
      this.approval = this.approvals.current;
      this.screen.refresh();
    });
    this.views = new ViewManager(this.screen, this.style, (id) => this.client.agentHistory(id));
    this.textStream = new TextStreamBridge(this.screen, this.views, this.style);
    this.subagents = new SubagentFeed(this.approvals, this.views, this.style);
    this.answerer = new ApprovalAnswerer({
      current: () => this.approval,
      respond: (requestId, decision, scope, sessionId) => this.client.respond(requestId, decision, scope, sessionId),
      refresh: () => this.screen.refresh(),
      unknownKey: (approval) => {
        if (this.screen.interactive) this.showNotice('Use ↑/↓ and Enter, or press y, a or n');
        else this.screen.print(approvalPrompt(approval.name, approval.args, this.style, approval.subagent));
      },
      fail: (message) => this.screen.print(this.style.red(`✗ ${sanitize(message)}`)),
    });
    this.nav = new AgentNavigator(this.views, this.subagents, () => this.screen.refresh(), (message) => this.showNotice(message));
    this.client = new SessionClient({
      socketPath: options.socketPath,
      cwd: options.cwd,
      sessionId: options.sessionId,
      reconnectDelayMs: options.reconnectDelayMs,
      onEvent: (event) => this.onEvent(event),
      onDelta: (_turnId, text) => { if (this.views.onMain) {
        this.streamedText = true;
        this.reasoningActivity.clear();
        this.textStream.delta(text);
      } },
      onReasoning: (_turnId, text) => { if (this.views.onMain) this.reasoningActivity.delta(text); },
      onCompact: compactProgressHandler({ screen: this.screen, indicators: this.indicators, views: this.views, style: this.style, finishStream: () => this.finishStream() }),
      onStatus: (message) => {
        this.status.disconnected();
        this.screen.print(this.style.dim(`· ${sanitize(message)}`));
      },
      onSnapshot: (snapshot) => this.onSnapshot(snapshot),
      onCommands: (commands) => {
        this.menu.commands = commands;
        this.screen.refresh();
      },
      onSubagentEvent: (subagent, event) => this.subagents.event(subagent, event),
      onSubagentChanged: (change, subagent) => this.subagents.changed(change, subagent),
      onSubagents: (statuses) => this.subagents.attached(statuses),
      onInfo: (info) => {
        this.status.attached(info);
        this.screen.refresh();
      },
    });
    const handlers: InputHandlers = {
      submit: (text) => void this.submit(text),
      interrupt: (source) => void this.onInterruptKey(source),
      eof: () => this.close(),
      approvalPending: () => this.approval !== null,
      approval: (action) => this.answerer.act(action),
      menuOpen: () => this.menu.open(this.input.editor?.text ?? '', this.approval !== null),
      menu: (action) => this.onMenuAction(action),
      panelOpen: () => this.panel.open,
      panel: (input) => this.panels.input(input),
      pickerOpen: () => this.nav.active,
      picker: (action) => this.nav.act(action),
      openPicker: (text) => this.nav.tryOpen(text),
      changed: () => {
        this.menu.textChanged(this.input.editor?.text ?? '');
        this.screen.refresh();
      },
    };
    this.input = interactive ? new RawInput(options.input, options.output, handlers) : new LineInput(options.input, handlers);
    this.commandRunner = createCommandRunner({
      style: this.style,
      commands: () => this.menu.commands,
      runCommand: (name, args) => this.client.runCommand(name, args),
      print: (line) => this.screen.print(line),
      exit: () => this.close(),
      showMenu: (view) => this.panels.show(view),
      refreshCommands: () => this.client.refreshCommands(),
    });
    this.panels = new PanelController({
      panel: this.panel, screen: this.screen, client: this.client,
      perform: (action) => performAction(this.commandRunner, action),
      error: (message) => this.screen.print(this.style.red(`✗ ${sanitize(message)}`)),
    });
    this.screen.setLive(() => this.view());
    if (interactive) options.output.on('resize', () => this.screen.refresh());
  }

  start(): Promise<void> {
    return runStartup({
      screen: this.screen,
      client: this.client,
      style: this.style,
      output: this.output,
      cwd: this.cwd,
      model: () => this.status.state.info?.model,
    });
  }

  /** Ctrl-C or Esc interrupts a running turn; when idle, Ctrl-C twice exits. */
  async onInterruptKey(source: 'ctrl-c' | 'escape' = 'ctrl-c'): Promise<void> {
    if (this.running) {
      const { interrupted } = await this.client.interrupt().catch(() => ({ interrupted: false }));
      this.showNotice(interrupted ? 'Interrupting…' : 'Nothing to interrupt');
      return;
    }
    if (source === 'escape') return;
    const now = Date.now();
    if (now - this.lastCtrlC < DOUBLE_PRESS_MS) {
      this.close();
      return;
    }
    this.lastCtrlC = now;
    this.showNotice('Press Ctrl-C again to exit');
  }

  close(): void {
    if (this.isClosed) return;
    this.isClosed = true;
    this.indicators.stop();
    this.approvals.clear();
    this.client.stop();
    this.input.close();
    this.screen.close();
    // Clear the composed/typed commands from the visible screen and leave only the gray resume line.
    this.screen.farewell(farewellLine(this.client.sessionId, this.style));
    this.closedResolve?.();
  }

  private view(): Layout {
    const editor = this.input.editor;
    const approval = this.approval === null ? null : { ...this.approval, selected: this.answerer.selected, waiting: this.approvals.waiting };
    return buildView(
      {
        running: this.running, frame: this.indicators.frame, approval, text: editor?.text ?? '', cursor: editor?.cursor ?? 0,
        status: this.status.state, sessionId: this.client.sessionId, cwd: this.cwd, notice: this.indicators.notice,
        activity: this.indicators.activity,
        menu: this.menu.view(editor?.text ?? '', this.approval !== null), confirmedCommand: this.menu.confirmed, panelRows: this.panel.rows(this.style, this.screen.width), subagents: this.subagents.entries(), panel: this.nav.panel(), team: this.team.state,
      },
      this.style,
      this.screen.width,
    );
  }

  private menuItems(): CommandInfo[] | null {
    return this.menu.items(this.input.editor?.text ?? '', this.approval !== null);
  }

  private onMenuAction(action: MenuAction): void {
    const editor = this.input.editor;
    const items = this.menuItems();
    if (editor === null || items === null) return;
    const outcome = this.menu.act(action, editor.text, items);
    if (outcome.type === 'complete') {
      editor.clear();
      editor.insert(outcome.text);
      // Enter/Tab selected this row: from here the input shows the chip, not the raw "/name".
      this.menu.confirmed = outcome.name;
    } else if (outcome.type === 'run') {
      // Settings/actions (/model, /approval, /exit, …): selection runs the command, it does not fill the input.
      this.menu.confirmed = undefined;
      editor.clear();
      void this.submit(`/${outcome.name}`);
    }
    this.screen.refresh();
  }

  private async submit(text: string): Promise<void> {
    const command = parseSlashCommand(text);
    // A leading "/word" is only a command when a command by that name exists.
    // Anything else (e.g. "/tmp is broken") is ordinary prompt text and goes to the model.
    if (command !== null && await this.isKnownCommand(command.name)) {
      await executeSlashCommand(this.commandRunner, command, text);
      return;
    }
    try {
      await this.client.submit(text);
    } catch (error) {
      this.screen.print(this.style.red(`✗ ${sanitize(errorText(error))}`));
    }
  }

  /**
   * "/" alone and a still-unknown list (daemon unreachable) go to the command
   * path, which knows best. The list arrives just after attach, so a command
   * typed in that window triggers a refresh before it is judged unknown.
   */
  private async isKnownCommand(name: string): Promise<boolean> {
    if (name === '') return true;
    if (this.menu.commands.length === 0) await this.client.refreshCommands().catch(() => undefined);
    return this.menu.commands.length === 0 || findCommand(this.menu.commands, name) !== undefined;
  }

  /** Assembled in the constructor via createCommandRunner. */
  private readonly commandRunner: CommandRunner;


  private onEvent(event: SessionEvent): void {
    this.status.apply(event);
    if (event.type === 'turn/started') {
      this.streamedText = false;
      this.reasoningActivity.reset();
      this.textStream.reset();
      this.setRunning(true);
    }

    if (event.type === 'turn/completed') this.setRunning(false);
    if (event.type === 'approval/requested') {
      this.approvals.requested({ requestId: event.requestId, name: event.name, args: event.args, sessionId: null, subagent: null });
      return;
    }
    if (event.type === 'approval/resolved') this.approvals.resolved(event.requestId);
    const wasStreamedText = this.streamedText;
    if (event.type === 'model/message' || event.type === 'model/attempt' || event.type === 'turn/completed') this.finishStream();
    this.team.apply(event);
    if (event.type.startsWith('team/')) {
      this.views.print(renderTeamHighlight(event, this.style));
      return;
    }
    // The markdown streamer already committed streamed answer text to screen and history.
    // A tool-call-only message has no text deltas, so fall through and render its reasoning.
    if (event.type === 'model/message' && wasStreamedText && event.message.text !== '') {
      if (event.partial) this.views.print(this.style.dim('(interrupted)'));
      return;
    }
    const shown = renderEvent(event, false, this.style);
    this.views.print(shown);
  }

  private onSnapshot(snapshot: SessionSnapshot): void {
    this.status.setUsage(snapshot.usage);
    this.team.reset(snapshot);
    this.setRunning(snapshot.state === 'running');
    for (const line of renderSnapshot(snapshot, this.style)) this.views.print(line);
    for (const pending of snapshot.pendingApprovals) this.approvals.requested({ ...pending, sessionId: null, subagent: null }, true);
  }

  private showApproval(approval: PendingApproval): void {
    this.approval = approval;
    this.answerer.selected = 0;
    if (this.screen.interactive) this.screen.refresh();
    else this.screen.print(approvalPrompt(approval.name, approval.args, this.style, approval.subagent));
  }

  private finishStream(): void {
    this.reasoningActivity.clear();
    if (this.streamedText) {
      this.streamedText = false;
      this.textStream.finish();
    }
  }


  private setRunning(running: boolean): void {
    this.running = running;
    if (!running && this.indicators.activity !== '') this.indicators.setActivity('');
    if (!this.screen.interactive) return;
    this.indicators.spin(running); this.screen.refresh();
  }

  private showNotice(text: string): void {
    if (!this.screen.interactive) { this.screen.print(this.style.dim(`· ${text}`)); return; }
    this.indicators.show(text);
    this.screen.refresh();
  }
}
