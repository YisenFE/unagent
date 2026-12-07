# unAgent Ratatui client

Parallel Rust/Ratatui TUI. The TypeScript client in `apps/tui` remains the default until this client has feature parity.

## Run from the repository

Install stable Rust (<https://rustup.rs>), then either:

```sh
pnpm tui:ratatui
```

or:

```sh
pnpm unagent --ui ratatui
```

The Node entry still handles argument parsing, daemon startup and (temporarily) the session picker, then launches this crate. During development it always runs `cargo run` so Rust edits are rebuilt. Packaged distributions can set `UNAGENT_RATATUI_BIN=/path/to/unagent-tui` to launch a native binary directly.

## Current scope

The Ratatui client now connects to the daemon socket and implements the core conversation loop:

- JSON-RPC `initialize` and `session.create` / `session.resume`;
- newline-delimited event stream reader;
- snapshot/event replay and live `session.event` / `session.delta` / `session.reasoning`;
- plain-text transcript rendering for user/assistant messages, reasoning fallback, tool calls/results, turn state and errors;
- basic single-line UTF-8-aware composer, submit, interrupt and Ctrl-C twice to exit;
- `y` / `a` / `n` approval responses;
- transcript scrolling with wheel, arrow, PageUp/PageDown;
- alternate screen and terminal restoration/panic hook.

Markdown is intentionally plain text for this parity slice; rendering will be replaced by the new block/markdown design. Not ported yet: slash-command menus, local command actions, Rust session picker, subagent/team panels, rich status/model/context footer, syntax-highlighted args/results, and collapsible blocks.
