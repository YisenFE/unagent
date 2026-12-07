# TUI domain — `apps/tui`

The terminal client for unAgent: a raw-mode interactive UI plus a plain line
mode, talking to the local daemon over the RPC socket. It projects events and
DTOs onto the screen and owns interaction state; agent, session and command
business rules stay in `packages/contracts`, `packages/kernel` and the
daemon/plugins.

## Capabilities

- Create/attach/resume a session with reconnect, sequence-deduped events,
  attach buffering and snapshot replay (`apps/tui/src/session-client.ts`).
- Stream model answer text through a block-aware markdown renderer. Reasoning
  drives a compact live activity preview; when the message has no visible body
  text, its latest actionable line becomes a one-line `✻` transcript narration
  before the tool rows (`reasoningNarration` in `apps/tui/src/render.ts`,
  `apps/tui/src/reasoning-activity.ts`, `apps/tui/src/app.ts`).
- Slash-command menu plus execution of daemon-provided `CommandInfo` commands
  and their `ClientAction` results (`apps/tui/src/commands.ts`).
- Approval menu and queue, including approvals raised by subagents
  (`apps/tui/src/approvals.ts`, `apps/tui/src/approval-answer.ts`).
- Agent tree panel, tabbed picker and per-agent transcript views
  (`apps/tui/src/subagents.ts`, `apps/tui/src/agent-nav.ts`,
  `apps/tui/src/agent-picker.ts`, `apps/tui/src/views.ts`).
- Probe, start and safely restart a stale background daemon
  (`apps/tui/src/daemon-probe.ts`, `apps/tui/src/daemon-launcher.ts`).
- Interactive session picker for `unagent resume`
  (`apps/tui/src/session-picker.ts`).

## Entry points and state ownership

- Bin `unagent` and `pnpm tui` run `apps/tui/src/main.ts` (see `bin` in
  `apps/tui/package.json` and the `tui` script in root `package.json`).
  `main.ts` parses flags via `parseTuiArgs` (`apps/tui/src/args.ts`), calls
  `ensureDaemon` unless `--no-daemon`, runs the resume picker, constructs
  `TuiApp`, and wires SIGINT plus the `exit` terminal-restore hook.
- `apps/tui/src/index.ts` is the public barrel used by colocated tests via
  `../src/index.ts`; the root package's `@unagent/tui` workspace dependency
  links its `unagent` bin, and no other workspace source imports it.
- `TuiApp` in `apps/tui/src/app.ts` is the composition root and de-facto
  state owner. There is no `state.ts` module: UI state lives in `TuiApp`
  fields and focused classes — `StatusTracker` (`status.ts`), `CommandMenu`
  (`commands.ts`), `ApprovalQueue` (`approvals.ts`), `SubagentFeed` and
  `SubagentTracker` (`subagent-feed.ts`, `subagents.ts`), `ViewManager`
  (`views.ts`), `AgentNavigator` (`agent-nav.ts`), `TeamTracker`
  (`team-view.ts`) and `Indicators` (`indicators.ts`).
- Mode is chosen in the `TuiApp` constructor from `TuiOptions.interactive`
  and TTY detection: `RawInput` plus a redrawable `Screen` on terminals,
  `LineInput` line mode for pipes, `--plain`, and test streams. `runStartup`
  (`apps/tui/src/startup.ts`) holds replay output with `Screen.hold` until the
  header can print first.

## Rendering map

- `apps/tui/src/screen.ts` `Screen`: scrollback plus one erasable bottom live
  region; each interactive frame is written in one call. Use `print` and
  `printRows` for committed lines, `stream`/`setPartial`/`endStream` for
  streamed text, `replace` for full view switches, and `hold`/`release`
  around startup.
- `apps/tui/src/view.ts` `buildView`/`ViewState`: pure composition of the live
  region — approval/activity rows, slash-command menu, the `layoutInput`
  input box, command `MenuPanel`, `statusRows`, the agent panel and team rows.
- `apps/tui/src/views.ts` `ViewManager`: per-view transcript storage (last
  `MAX_LINES`), lazy history through `agent.history`, and `Screen.replace` on
  switch. Do not confuse this file with `view.ts`.
- `apps/tui/src/render.ts` maps `SessionEvent` and `SessionSnapshot` to lines
  (`renderEvent`, `renderSnapshot`, `approvalPrompt`,
  `renderSubagentEvent`); unhandled event types render nothing via the
  `default` case.
- Support layers: `style.ts` (`createStyle`, `styleSequence`; the `NO_COLOR`
  env variable is read inline in `app.ts` and documented on `TuiOptions.color`
  in `options.ts`), `text.ts`
  (`sanitize`, `displayWidth`, grapheme-safe truncation), `layout.ts`
  (`wrap`, `layoutInput`, `NO_WRAP`), `highlight.ts` selection bars, `box.ts`
  framed panels (`BOX_MAX`), `header.ts` header/pixel intro, `status.ts`
  token/model/footer rows, `menu-panel.ts` `MenuView` lists,
  `command-chip.ts` and `compact-progress.ts`.
- Markdown pipeline in `apps/tui/src/markdown/`: `blocks.ts` (`parseBlocks`),
  `inlines.ts` (`parseInlines`), `render.ts` (`renderMarkdown`,
  `renderBlockRows`; headings, lists, task lists, quotes, code boxes and
  width-degrading tables), `highlight.ts` (`highlightCode`), and `stream.ts`
  (`MarkdownStream`, `MarkdownHost`), which commits finalized blocks once and
  repaints the single open block. `TextStreamBridge` in
  `apps/tui/src/markdown-bridge.ts` is the app-level caller.

## Change entry table

| Change surface | Start here | Also check |
| --- | --- | --- |
| Slash commands: names, args, behavior | Contracts `packages/contracts/src/commands.ts` (`CommandInfo`, `CommandResult`, `ClientAction`, `MenuView`) and built-ins in `plugins/commands-core/src`; the TUI never runs command logic | Parse/menu/local unknown rejection in `apps/tui/src/commands.ts`; side effects in `command-runner.ts` and `performAction`; menu rows in `view.ts`; interactive lists in `menu-panel.ts`; `apps/tui/test/commands.test.ts` |
| Markdown rendering and streaming | `apps/tui/src/markdown/blocks.ts`, `inlines.ts`, `render.ts`, `stream.ts` | Code colors in `markdown/highlight.ts`; app wiring in `markdown-bridge.ts`; tests `markdown-blocks.test.ts`, `markdown-inlines.test.ts`, `markdown-render.test.ts`, `markdown-stream.test.ts`, `markdown-highlight.test.ts` under `apps/tui/test/` |
| Keyboard, input and line editing | `apps/tui/src/input.ts` (`RawInput`, `LineInput`, `InputHandlers`) | Key normalization and Shift+Return/CSI-u handling in `keys.ts`; buffer edits in `line-editor.ts`; dispatch precedence is Ctrl-C/D, pending approval, open command panel, then picker/slash menu/typing; `keys.test.ts`, `line-editor.test.ts`, `approval-menu.test.ts` |
| Agent tree, picker and subagent views | `apps/tui/src/subagents.ts`, `agent-nav.ts`, `agent-picker.ts`, `subagent-feed.ts`, `views.ts` | Notifications in `session-client.ts` and `TuiApp.onEvent`; progress folding via `foldAgentProgress` from `packages/contracts/src`; approval targeting in `approval-answer.ts`; `subagents.test.ts`, `subagent-approval.test.ts`, `team-view.test.ts` |
| Restart confirmation UX and launcher wiring | Confirmation copy, TTY prompt/menu behavior, and spawn entry in `apps/tui/src/main.ts`, plus `apps/tui/src/daemon-launcher.ts` (`ensureDaemon`), `daemon-probe.ts` (`probeDaemon`, `staleReasons`), and `daemon-process.ts` | Safety thresholds and shutdown semantics are owned by [Daemon RPC](../daemon-rpc/index.md); `daemon.status`/`daemon.shutdown` live in `packages/protocol/src/methods.ts`, and tests live in `apps/tui/test/daemon-launcher.test.ts`. |
| Event/transcript rendering | `apps/tui/src/render.ts` | Contract event/snapshot shapes; width and `sanitize` handling; `apps/tui/test/screen.test.ts`, `plan-render.test.ts`, `code-mode-view.test.ts` |
| CLI flags and process entry | `apps/tui/src/main.ts`, `apps/tui/src/args.ts`, `apps/tui/src/options.ts` | `apps/tui/test/args.test.ts`, `exit-farewell.test.ts` |
| Opening URLs / `ClientAction` side effects | `apps/tui/src/open-url.ts` (`isOpenable` scheme allowlist, `openInBrowser`), `apps/tui/src/command-runner.ts` (`openUrl`, `performAction`) | Treat model/command-supplied URLs as untrusted; `apps/tui/test/open-url.test.ts` |
| Resume/session picker | `apps/tui/src/session-picker.ts` | `apps/tui/test/session-picker.test.ts` |

## Daemon/protocol boundary

- All socket RPC lives in `SessionClient`, built on `RpcPeer`,
  `typedClient` and `LineDecoder` from `@unagent/protocol`. Calls:
  `initialize`, `session.create`/`session.resume`, `turn.submit`/
  `turn.interrupt`, `command.list`/`command.run`, `agent.history`,
  `approval.respond`. Notifications: `session.event`, `session.delta`,
  `session.reasoning`, `session.compact`, `agent.event`, `agent.changed`.
  The launcher's short-lived probe additionally calls `daemon.status` and
  `daemon.shutdown`, gated by the `daemon.control` capability.
- Reconnect/seq handling keeps rendering correct across disconnects
  (`SessionClient.apply` ignores `seq <= lastSeq`); it is not a second event
  log. Persistence, resume semantics and approval policy remain
  daemon/kernel responsibilities.
- Dependency boundary from `apps/tui/package.json`: runtime dependencies are
  `@unagent/contracts`, `@unagent/protocol` and `@unagent/daemon`;
  `@unagent/kernel` is dev-only for tests, and no file under `apps/tui/src`
  imports `@unagent/kernel`. The only daemon value import in `src` is
  `restartRequiredSettingsHash` from `@unagent/daemon/settings-policy` in
  `daemon-probe.ts`; `main.ts` resolves `@unagent/daemon/main` as the spawn
  entry.
- Treat model/tool/error strings as untrusted: route new render sites through
  `sanitize` and width-limited `preview`/`truncate` helpers.

## Local rules and traps

- A leading `/word` is a command only when the daemon command list knows it;
  unknown slash text such as `/tmp/x` is submitted as prompt text. See
  `parseSlashCommand` and `TuiApp.isKnownCommand` in `commands.ts`/`app.ts`.
- `Screen.width` reserves one column (`columns - 1`, minimum 20); every live
  row must fit that width or the erase/redraw row count drifts.
- Streamed assistant text is printed once: `TuiApp` tracks `streamedText`,
  routes answer deltas through `TextStreamBridge`, and `onEvent` skips the
  matching `model/message` body render. Visible text has priority; when it is
  blank, `renderEvent`/`projectSnapshot` fall back to the latest concise line
  from `message.reasoning` so tool-call batches retain a preceding status
  without dumping the full private reasoning trace.
- Interactive key handling is a strict precedence chain in `RawInput.handle`;
  adding a surface means inserting it at the right precedence and exposing an
  `InputHandlers` predicate.

## Tests

- Tests are colocated in `apps/tui/test/*.test.ts`. `apps/tui/test/vt.ts`
  provides `VirtualTerminal` for ANSI screen assertions. Integration tests
  start a real socket daemon via `startTestDaemon` from the repo-root
  `test/support/daemon.ts` (tests import it as
  `../../../test/support/daemon.ts`; there is no `apps/tui/test/support/`),
  script models with `FakeModel`/`say` from `@unagent/testkit`, and register
  real plugins such as `commandsCore` and `multiagentDefault`.
- Run one file from the repo root:
  - `pnpm vitest run apps/tui/test/commands.test.ts`; `pnpm vitest run apps/tui/test/screen.test.ts`; `pnpm vitest run apps/tui/test/app.test.ts`.
  - markdown: `pnpm vitest run apps/tui/test/markdown-render.test.ts` (plus the other `markdown-*.test.ts` files).
- Root `vitest.config.ts` sets `testTimeout: 20_000`.
  `apps/tui/test/daemon-launcher.test.ts` spawns real daemon processes and
  `apps/tui/test/subagent-approval.test.ts` drives multi-agent daemon flows;
  both are process-heavy and may time out under high-concurrency full runs.
  Rerun that test file in isolation before calling a timeout a regression.
- For a TUI change, run the targeted test file plus `pnpm typecheck` and
  `pnpm lint`; use `pnpm check` when protocol, contracts or daemon behavior
  changes too.

## Update triggers

Update this index when:

- The `main.ts`/`args.ts` entry, bin wiring, flags or interactive/plain mode
  split changes.
- A new RPC method/notification or consumed contract shape (`SessionEvent`,
  `CommandInfo`, `ClientAction`, `MenuView`, `AgentStatus`) changes the TUI
  surface.
- Key dispatch precedence changes or a new top-level key-taking surface
  (modal, panel, picker) is added in `input.ts`.
- A markdown block/inline kind or the block-commit streaming contract changes
  under `apps/tui/src/markdown/`.
- The agent-tree protocol, tabs, picker windowing or per-agent view lifecycle
  changes.
- Daemon discovery, build/settings staleness, restart confirmation or spawn
  entry changes in `daemon-launcher.ts`, `daemon-probe.ts`,
  `daemon-process.ts` or `main.ts`.
- The test layout, canonical targeted commands or timeout/concurrency
  guidance changes.
