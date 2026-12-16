<div align="center">

# 🤖 unAgent

**A local-first, plugin-powered terminal coding agent.**

A fast Rust/Ratatui TUI front-end, a Node.js daemon, and an event-sourced
kernel — composed entirely from plugins. Your sessions are logged to JSONL,
survive crashes, and can be resumed exactly where they stopped.

[![CI](https://github.com/unagent-dev/unagent/actions/workflows/ci.yml/badge.svg)](https://github.com/unagent-dev/unagent/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D22.18-339933?logo=node.js&logoColor=white)](https://nodejs.org)
[![Rust](https://img.shields.io/badge/rust-stable-orange?logo=rust&logoColor=white)](https://www.rust-lang.org)

</div>

```text
┌──────────────────────────────────────────────────────────────────────┐
│  unAgent  ·  deepseek-flash                            ● connected     │
├──────────────────────────────────────────────────────────────────────┤
│  🤖  HD avatar            unAgent                                    │
│  (Kitty blink loop)      agentic terminal · / for commands           │
│                          model   deepseek-flash                      │
│                          session resume-7f3a                          │
│                                                                      │
│  ✻ Planning the refactor…                                            │
│  ⏺ shell  pnpm test                                                 │
│  ⏺ fs     edit packages/kernel/src/session.ts                        │
│  ✔ 142 tests passed                                                  │
│                                                                      │
├──────────────────────────────────────────────────────────────────────┤
│  › _                                                                 │
└──────────────────────────────────────────────────────────────────────┘
```

> Early beta. The npm CLI currently bundles the **macOS Apple Silicon
> (`darwin-arm64`)** TUI; Linux and Windows are built from source (CI builds
> and tests the Rust TUI on all three).

---

## ✨ Why unAgent

- **🧠 Event-sourced kernel** — every session is an append-only `events.jsonl`
  log. Interrupt, resume, replay and crash-recover are first-class, not an
  afterthought.
- **🧩 Everything is a plugin** — models, tools, approval, memory, storage,
  MCP, prompts, the agent loop and even the TUI boundary are registered
  capabilities wired through typed `Services` / `PluginContext`.
- **🔌 Bring your own model** — OpenAI-compatible providers and Anthropic are
  built in; point it at DeepSeek, local gateways, relays or any compatible
  endpoint. Switch models from the TUI without restarting.
- **🛡️ Safety at the boundary** — approval modes (`ask` / `read-only` /
  `allow-all`), workspace path checks, symlink escapes and a sandboxed shell
  tool. Prompt text is never the enforcement boundary.
- **🛠️ Real tools, real control** — filesystem, shell, web and plan tools,
  plus **MCP** servers, subagents/team trees, and a code-mode script runtime.
- **🤝 Multi-agent** — spawn and supervise child sessions as a tree; each is
  an actor with its own log and grant-checked command bus.
- **🧠 Memory & compaction** — local cross-session memory with consolidation
  and context compaction so long runs stay fast and cheap.
- **📚 Skills & `AGENTS.md`** — vendor-neutral instruction loading from the
  Git-root-to-cwd chain and `~/.agents/AGENTS.md`, plus package/user/project
  skills.
- **🖥️ A native-feeling Rust TUI** — streaming markdown + syntax
  highlighting, tool shimmer, approval/ask overlays, slash palette, session
  picker, mouse, clipboard, wheel scroll and CJK/IME-aware caret handling.
- **🎨 Replaceable HD avatar** — drop a Kitty-protocol animation/PNG into
  `~/.unAgent/avatar` and the startup robot becomes yours; half-block frames
  are the universal fallback.
- **🔒 Local-first** — your code, keys and session logs stay on your machine;
  the daemon listens on a Unix socket / Windows named pipe.

---

## 🏗️ Architecture

One repository, three runtimes, one typed contract layer.

```text
┌───────────────────────────────────────────────────────────────┐
│  apps/tui-rs · Rust + Ratatui (the only terminal client)      │
│  rendering · input/IME · markdown · approvals · avatar/Kitty  │
└───────────────────────────────┬───────────────────────────────┘
                                │ newline-JSON RPC
                                │ Unix socket / Windows named pipe
┌───────────────────────────────▼───────────────────────────────┐
│  apps/daemon · Node.js + TypeScript                           │
│  startup · settings.toml · model catalog · plugin profile     │
└───────────────────────────────┬───────────────────────────────┘
                                │ typed Services / PluginContext
┌───────────────────────────────▼───────────────────────────────┐
│  packages/kernel · event-sourced runtime                       │
│  sessions · agent tree · command bus · turns · JSONL log      │
└───┬──────────┬──────────┬──────────┬──────────┬────────────────┘
    │          │          │          │          │
  models     tools      MCP       memory    skills / commands
```

| Layer | Path | Role |
| --- | --- | --- |
| Contracts | [`packages/contracts`](packages/contracts) | Shared event/command/tool/service types and version constants |
| Protocol | [`packages/protocol`](packages/protocol) | Typed RPC methods, JSON framing, socket/home paths |
| Kernel | [`packages/kernel`](packages/kernel) | Plugin host, command bus, sessions, turns, model calls, event log |
| Daemon | [`apps/daemon`](apps/daemon) | Local RPC server, settings/model loading, default plugin profile |
| TUI | [`apps/tui-rs`](apps/tui-rs) | Rust/Ratatui client and Kitty image renderer |
| Testkit | [`packages/testkit`](packages/testkit) | `FakeModel`, `say(...)`, `testProfile` for fast tests |
| Plugins | [`plugins`](plugins) | Independently packaged capabilities |

### Plugin ecosystem

- **Models** — `model-openai-compat`, `model-anthropic`, `model-source-http`
- **Tools** — `tools-fs`, `tools-shell`, `tools-web`, `tools-plan`, `mcp-client`
- **Safety** — `approval-auto`, `approval-client`, `workspace-local`, `validator-ajv`
- **Agents & loop** — `loop-default`, `multiagent-default`, `user-input`, `commands-core`
- **Context & memory** — `context-default`, `compaction`, `memory-local`
- **Storage & runtime** — `store-jsonl`, `plugin-runner-node`, `plugin-store-local`, `packages-local`
- **Prompt** — `prompt-default` (layers `AGENTS.md` and skills)

---

## 🚀 Quick start

Requirements: **Node.js ≥ 22.18**, **pnpm 11**, and a stable **Rust** toolchain.

```sh
corepack enable && corepack prepare pnpm@11.21.0 --activate
pnpm install
pnpm tui
```

On first launch the daemon writes a settings template to `~/.unAgent`.
Configure a model provider and API key there (or use an `api_key_env`), then
run `pnpm tui` again. `pnpm daemon` runs just the daemon.

Install the published CLI (Apple Silicon macOS for now):

```sh
npm i -g @unagent/cli   # or: pnpm add -g @unagent/cli
unagent
```

Run from source on Linux/Windows, or to get the newest features:

```sh
pnpm tui                 # build + run the Rust TUI via cargo
pnpm avatar status       # inspect the installed avatar replacement
```

---

## 🎨 Replace the avatar

The TUI loads a prepared replacement from `~/.unAgent/avatar` — it does not
convert images itself. Drop in a Kitty animation (`kitty.json` + `kitty/*.png`),
a static `avatar.png`, or a universal half-block `avatar.json`.

```sh
pnpm avatar status       # what is installed
pnpm avatar reset        # restore the built-in robot
```

See the [replace-avatar runbook](.agents/runbooks/replace-tui-avatar.md) for
the full asset contract, sizing and troubleshooting.

---

## 🛠️ Development

```sh
pnpm check                       # typecheck + lint + deps + docs + tests
pnpm test                        # Vitest suite
pnpm typecheck
pnpm lint

cargo test --manifest-path apps/tui-rs/Cargo.toml
cargo clippy --manifest-path apps/tui-rs/Cargo.toml --all-targets
cargo fmt --manifest-path apps/tui-rs/Cargo.toml

pnpm cli:pack                    # build the self-contained npm tarball
```

We use pnpm (not npm/yarn) for the workspace. Core flows are protected by
focused tests; prefer `@unagent/testkit` fakes over real models.

## 📚 Documentation

- [AGENTS.md](AGENTS.md) — always-on contributor guide and path router
- [Architecture domains](.agents/domains/) — kernel, daemon/RPC, plugins, TUI
- [Runbooks](.agents/runbooks/) — verification, publishing, avatar replacement
- [TUI README](apps/tui-rs/README.md) — rendering, CLI and avatar details
- [CONTRIBUTING.md](CONTRIBUTING.md) — workflow and knowledge policy

## 🗺️ Status

Early beta — the architecture and core loop are stable and tested, while the
packaged platform coverage and some polish are still landing. Issues and
feedback are welcome on GitHub.

## 📄 License

[MIT](LICENSE) © Ryan Xiang
