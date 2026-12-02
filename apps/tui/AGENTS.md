# AGENTS.md — `apps/tui`

Local guidance for the terminal client. The root
[`AGENTS.md`](../../AGENTS.md) applies; the full rendering map, state-owner
inventory and change table live in the
[TUI domain doc](../../.agents/domains/tui/index.md).

## Run and test

```sh
pnpm tui                                        # interactive TUI
pnpm vitest run apps/tui/test/commands.test.ts
pnpm vitest run apps/tui/test/screen.test.ts apps/tui/test/app.test.ts
pnpm vitest run apps/tui/test/markdown-render.test.ts
```

The package bin is `unagent` (`src/main.ts`); root scripts `pnpm tui`,
`pnpm unagent` and `pnpm start` all run that entry.

## Start here

- `src/main.ts`, `args.ts`, `options.ts` — flags (`--plain`, `--no-daemon`,
  resume), daemon ensure/probe, SIGINT and terminal-restore wiring.
- `src/app.ts` — `TuiApp`, the composition root and de-facto state owner.
- `src/screen.ts`, `view.ts`, `views.ts`, `render.ts` — low-level screen, live
  view composition, transcript view manager and event rendering. Do not
  confuse `view.ts` with `views.ts`.
- `src/input.ts`, `keys.ts`, `line-editor.ts` — raw input, key normalization,
  editing; strict handler precedence chain.
- `src/markdown/` and `markdown-bridge.ts` — block/inline parsing, rendering
  and single-open-block streaming.
- `src/commands.ts`, `command-runner.ts`, `approvals.ts`, `approval-answer.ts`
  — slash menu, `ClientAction` effects, approval queue.
- `src/subagents.ts`, `agent-nav.ts`, `agent-picker.ts`, `subagent-feed.ts`,
  `team-view.ts` — agent tree, tabs, picker and team views.
- `src/daemon-probe.ts`, `daemon-launcher.ts`, `daemon-process.ts`,
  `session-client.ts` — RPC client and daemon lifecycle boundary.

## Boundaries and traps

- Runtime dependencies are only `@unagent/contracts`, `@unagent/protocol` and
  `@unagent/daemon`; `@unagent/kernel` is dev-only and no file under `src`
  imports it. All RPC goes through `SessionClient`/`RpcPeer`.
- A leading `/word` runs only when the daemon command list knows it; text such
  as `/tmp/x` is submitted as prompt text. Command logic belongs in
  `plugins/commands-core`, never in the TUI.
- `Screen.width` reserves one column (`columns - 1`, minimum 20); live rows
  must fit or erase/redraw row counts drift.
- Streamed assistant text is printed once via `TextStreamBridge`; the matching
  final `model/message` event must not render a second copy.
- Key dispatch has a strict precedence (Ctrl-C/D, pending approval, open
  command panel, then picker/slash menu/typing). A new key-taking surface must
  insert at the right point and expose an `InputHandlers` predicate.
- Route model/tool/error/URL strings through `text.ts` `sanitize` and width
  limits; URL opening goes through `open-url.ts`'s scheme allowlist.
- `test/vt.ts` provides `VirtualTerminal`. `daemon-launcher.test.ts` and
  `subagent-approval.test.ts` are process-heavy; rerun in isolation if a full
  suite times out, per the
  [verification runbook](../../.agents/runbooks/verification.md).
