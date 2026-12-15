# unAgent

A local-first, plugin-based terminal coding agent. It combines a Rust/Ratatui
terminal UI with a Node.js daemon and an event-sourced kernel.

Status: early beta. The npm CLI currently bundles the macOS Apple Silicon
(`darwin-arm64`) TUI; Linux and Windows distribution is planned. Build from source
on other platforms.

## Run from source

Requirements: Node.js >= 22.18, pnpm 11, and a Rust toolchain.

```sh
corepack enable && corepack prepare pnpm@11.21.0 --activate
pnpm install
pnpm tui
```

`pnpm daemon` runs the daemon alone. First launch writes a settings template
under `~/.unAgent`; configure a model provider and API key there.

## Development

- `pnpm check` runs typecheck, lint, dependency layering, doc anchors and tests.
- `pnpm test` runs the core-focused Vitest suite.
- `cargo test --manifest-path apps/tui-rs/Cargo.toml` runs the Rust tests.
- `pnpm cli:pack` builds the self-contained npm tarball.

See [CONTRIBUTING.md](CONTRIBUTING.md) for the workflow and policies.

## Documentation

- [AGENTS.md](AGENTS.md) — agent/contributor guide and path routing table
- [Architecture domains](.agents/domains/) — kernel, daemon/RPC, plugins, TUI
- [Runbooks](.agents/runbooks/) — verification and publishing

## License

MIT — see [LICENSE](LICENSE).
