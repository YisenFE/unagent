<p align="center">
  <img src="https://img.shields.io/badge/license-MIT-blue" alt="License: MIT">
  <img src="https://img.shields.io/badge/node-%3E%3D22.18-brightgreen" alt="Node >= 22.18">
  <img src="https://img.shields.io/badge/rust-2021-orange" alt="Rust 2021">
  <img src="https://img.shields.io/badge/status-beta-amber" alt="Status: beta">
  <img src="https://img.shields.io/badge/platform-macOS%20arm64-lightgrey" alt="Platform: macOS arm64">
</p>

<h1 align="center">unAgent</h1>

<p align="center"><strong>A local-first, plugin-first terminal coding agent with an event-sourced kernel and a fast Rust TUI.</strong></p>

<p align="center">
  <a href="README.zh-CN.md">简体中文</a> ·
  <a href="CONTRIBUTING.md">Contributing</a> ·
  <a href="AGENTS.md">Agent guide</a> ·
  <a href=".agents/domains/">Architecture docs</a>
</p>

---

unAgent runs entirely on your machine. A Rust/Ratatui terminal UI talks to a
Node.js daemon over JSON-RPC, while an event-sourced kernel records every turn,
tool call and decision as a durable JSONL log. Close the terminal, restart the
daemon, or crash mid-turn — the session can resume from the log instead of
starting over.

```text
$ unagent

  unAgent · session sess_8f3a · model example-pro

  ❯ why does the cursor jump while the shimmer runs?

  ⏺ grep cursor_backend in apps/tui-rs/src
  ⎿  Found the single-hardware-cursor flush boundary
  ⏺ edit_file apps/tui-rs/src/cursor_backend.rs
  ⎿  Diff + final MoveTo now flush atomically
  ✓ cargo test --manifest-path apps/tui-rs/Cargo.toml
```

## Why unAgent

- **Crash-proof sessions.** Every durable fact is an appended event; resume
replays the log and recovers interrupted work. Streaming text is transport-only.
- **A real terminal UI, not a web page.** Rust + Ratatui renders markdown,
tables, code blocks, approvals, slash palettes and live shimmer with careful
CJK width and IME cursor handling.
- **Everything is a plugin.** Models, tools, MCP servers, memory, skills,
approval policies, stores and even the agent loop are replaceable workspace
packages behind typed contracts.
- **Safety boundaries by default.** Workspace path containment, sandboxed shell
execution, approval gates and a fail-closed shutdown path are enforced in code,
not just prompted.
- **Cross-vendor instructions.** Loads the standard `AGENTS.md` chain
(Git-root to cwd plus `~/.agents/AGENTS.md`); no vendor-specific parser lock-in.
- **Built for collaboration.** Spawn bounded subagents and teams, use the
`ask_human` tool for arrow-selectable questions, and keep a live agent catalog.

## Feature tour

| Area | What is included |
| --- | --- |
| Agent loop | Turn pipeline, step/parallel tool control, cooperative interruption, reasoning and usage tracking |
| Models | Anthropic Messages and OpenAI-compatible providers, HTTP model discovery, effort ladders, SSE streaming |
| Tools | `read_file`, `write_file`, `edit_file`, `list_dir`, `glob`, `grep`, shell with background tasks, web fetch, `update_plan` |
| Extensibility | Typed plugin contract, service injection/topological load order, hooks and stages, sandboxed model-written plugins |
| MCP | One daemon-wide MCP hub, stdio/HTTP servers, tool/command sync and OAuth flow |
| Skills | Package (`<pkg>:`), user-global (`user:`) and project (`project:`) scopes; `/create-skill` scaffolding |
| Memory | Local file-backed cross-session memory with scoped projects, extraction, consolidation and review |
| Interaction | Approval inbox, `ask_human` questions, slash commands (`/init`, `/code`, `/workflow`, `/model`, `/compact`, `/memory`) |
| Durability | JSONL event log, snapshot projection, crash recovery, session resume and restart-safe writes |
| TUI | Markdown/highlight rendering, clickable links, selection/copy, session picker, reconnect and panic hook |

## Architecture

```text
┌──────────────────────────────┐      newline JSON-RPC 2.0       ┌─────────────────────────────┐
│  apps/tui-rs (Rust/Ratatui)   │  ◄──────────────────────────►   │  apps/daemon (Node.js)       │
│  ui · model · markdown · rpc  │       unix socket / named pipe  │  connection · server · profile│
│  cursor_backend · transport  │                                 └──────────────┬──────────────┘
└──────────────────────────────┘                                                │
                                                                                 ▼
                                              ┌──────────────────────────────────────────────┐
                                              │ packages/kernel                             │
                                              │ session actor · command bus · event log      │
                                              │ agent tree · tool pipeline · recovery       │
                                              └───────────────┬──────────────────────────────┘
                                                              │ typed contracts
            ┌─────────────────────────────────┬──────────────┴───────────────┬──────────────────────────┐
            ▼                                 ▼                              ▼                          ▼
     plugins/model-*                  plugins/tools-*                   plugins/mcp-client        plugins/memory-local
     anthropic / openai-compat       fs · shell · web · plan         MCP hub · OAuth            skills · stores · approval
```

The layering is enforced by `pnpm check:deps` and the lint import bans:
`packages/contracts` is dependency-free, `packages/kernel` only depends on
`node:` and contracts, and plugins never import the kernel or other plugins.

## Install

The npm package `@unagent/cli` currently ships a macOS Apple Silicon
(`darwin-arm64`) TUI binary as a beta. Other platforms build from source for now.

```sh
npm install -g @unagent/cli@beta
unagent
```

On first run it writes a settings template under `~/.unAgent`; add a model
provider and API key, then start again.

## Build from source

Requirements: Node.js >= 22.18, pnpm 11, and a stable Rust toolchain.

```sh
corepack enable && corepack prepare pnpm@11.21.0 --activate
pnpm install
pnpm tui          # build and run the Rust TUI against the dev daemon
pnpm daemon       # run only the Node daemon
```

Build the self-contained CLI tarball (Node bundles + release TUI):

```sh
RUSTFLAGS="--remap-path-prefix=$HOME=/build" pnpm cli:pack
pnpm cli:sim      # pack, install into a temp prefix and smoke-test --help
```

See [`.agents/runbooks/publish-cli.md`](.agents/runbooks/publish-cli.md) for the
full npm release procedure.

## Commands

| Command | Purpose |
| --- | --- |
| `pnpm tui` | Build and run the Rust terminal UI |
| `pnpm daemon` | Run the Node daemon entry point |
| `pnpm test` | Run the core-focused Vitest suite |
| `pnpm typecheck` | Type-check the TypeScript workspace |
| `pnpm lint` | Run rslint with zero warnings allowed |
| `pnpm check:deps` | Enforce package dependency layering |
| `pnpm check:docs` | Verify doc links and test anchors |
| `pnpm check` | All of the above plus tests |
| `pnpm cli:pack` | Build the npm CLI tarball |
| `pnpm cli:sim` | Isolated pack/install/help smoke test |

Rust checks: `cargo test --manifest-path apps/tui-rs/Cargo.toml`,
`cargo clippy --manifest-path apps/tui-rs/Cargo.toml --all-targets`,
`cargo fmt --manifest-path apps/tui-rs/Cargo.toml`.

## Documentation

- [AGENTS.md](AGENTS.md) — always-loaded guide for agents and contributors, with the path routing table
- [`.agents/domains/`](.agents/domains/) — kernel, daemon/RPC, plugins, and TUI architecture maps
- [`.agents/runbooks/`](.agents/runbooks/) — verification and publishing procedures
- [`.agents/CONTRIBUTING.md`](.agents/CONTRIBUTING.md) — knowledge ownership and doc standards
- [`packages/cli/README.md`](packages/cli/README.md) — npm package details

## Contributing

Contributions are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) for the dev
setup, vertical-slice workflow, testing policy and commit conventions. Please do
not include internal endpoints, hostnames, keys or personal paths in issues or
pull requests; use `example.com` placeholders.

## License

Released under the [MIT License](LICENSE).