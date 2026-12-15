# unAgent

A local-first, plugin-based terminal coding agent. It pairs a fast Rust/Ratatui
TUI with a Node.js RPC daemon and an event-sourced kernel, so sessions survive
crashes and restarts.

## Highlights

- Event-sourced sessions with a JSONL log, resume and crash recovery
- Model/tool pipeline with approval and sandbox enforcement boundaries
- Pluggable model providers, tools, MCP servers, skills and memory
- Cross-vendor project instructions via AGENTS.md
- Collaborative subagents and optional live review agents
- Rust TUI with markdown rendering, clickable links and streaming output

## Install

The npm package is currently a macOS Apple Silicon (darwin-arm64) preview.

    npm install -g @unagent/cli@beta --registry=https://registry.npmjs.org

Then run:

    unagent

On first launch it writes a settings template under ~/.unAgent; fill in a model
provider and API key, then start again.

## Build from source

Requirements: Node.js >= 22.18, pnpm, and a Rust toolchain.

    pnpm install
    pnpm typecheck
    pnpm test
    pnpm tui

To build the self-contained CLI tarball:

    pnpm cli:pack
    npm install -g packages/cli/unagent-cli-0.1.0.tgz

## Repository layout

- apps/tui-rs — Rust/Ratatui terminal UI
- apps/daemon — local RPC daemon, settings and model wiring
- packages/contracts — shared interfaces and event/tool contracts
- packages/kernel — sessions, agent tree, command bus and model pipeline
- packages/protocol — RPC framing and shared path helpers
- plugins/* — model providers, tools, approval, memory, skills and more
- AGENTS.md — guide for coding agents and contributors
- .agents/ — domain docs, runbooks and ADRs

## Testing policy

Tests protect core flows rather than coverage counts. See the Testing section
of AGENTS.md for when new unit tests are expected.

## License

MIT — see LICENSE.
