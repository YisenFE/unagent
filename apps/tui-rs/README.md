# unAgent TUI (Rust/Ratatui)

The sole terminal client for unAgent: a Rust + Ratatui UI over the local Node daemon.

## Run from the repository

Install Node >= 22.18 (the daemon runs `apps/daemon` directly from TypeScript) and stable Rust.

    pnpm install
    pnpm tui            # builds and runs the Rust client via cargo

The client ensures the daemon is running: if no endpoint accepts connections it spawns
`node apps/daemon/src/main.ts --socket <endpoint>` detached, appends output to
`~/.unAgent/daemon.log`, and waits for the endpoint. Pass `--no-daemon` to skip this and
start the daemon yourself with `pnpm daemon`. A prebuilt binary can be selected with
`UNAGENT_RATATUI_BIN=/path/to/unagent-tui`.

## CLI

    unagent [options] [session-id]
    unagent resume [session-id]

Options: `--cwd <path>` (defaults to the current directory), `--socket <path>`,
`--session <id>`, `--pick-session` (numbered chooser), `--no-daemon`, `-h`.

The default endpoint is `$UNAGENT_HOME/daemon.sock` (or `~/.unAgent/daemon.sock`); on
Windows x64 it is the named pipe matching `packages/protocol/src/paths.ts`.

## Develop

    cargo test --manifest-path apps/tui-rs/Cargo.toml
    cargo clippy --manifest-path apps/tui-rs/Cargo.toml --all-targets
    cargo fmt --manifest-path apps/tui-rs/Cargo.toml

Modules: `main` (CLI/run loop), `ui` (rendering/input), `cursor_backend`
(coalesced cursor/flush backend), `model` (state/events), `markdown`
(rendering/highlight), `rpc` (JSON-RPC), `transport` (Unix socket / Windows pipe),
`daemon` (bootstrap), `session_picker` (pre-TUI chooser), `intro`.

## Rendering and caret

The terminal has a single hardware cursor and ratatui moves it while writing
the diff. `src/cursor_backend.rs` (`CoalescedCursorBackend`) queues the final
`MoveTo` to the composer and flushes it together with the frame diff, while
suppressing ratatui's per-frame `Show`; frames are wrapped in synchronized
output (`ESC[?2026h/l`) so supporting terminals present them atomically.
Without this, the visible/IME-anchored cursor can linger on a shimmer or
status cell across a flush boundary.

The caret is the native blinking block cursor with the terminal default color.
Do not replace it with a buffer-drawn block or toggle `Show`/`Hide` per frame
(that causes flicker). Keep `frame.set_cursor_position` at the composer cell:
the same coordinate anchors CJK IME candidate windows.

Release binaries should be built with path remapping so build-machine paths do
not ship in the binary:

    RUSTFLAGS="--remap-path-prefix=$HOME=/build" cargo build --release --manifest-path apps/tui-rs/Cargo.toml
