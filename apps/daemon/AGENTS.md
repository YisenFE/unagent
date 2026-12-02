# AGENTS.md — `apps/daemon`

Local guidance for the headless RPC daemon. The root
[`AGENTS.md`](../../AGENTS.md) applies; method wiring detail, settings keys,
socket/home paths and restart-safety semantics are owned by the
[daemon RPC domain doc](../../.agents/domains/daemon-rpc/index.md).

## Run and test

```sh
pnpm daemon                              # node apps/daemon/src/main.ts
pnpm vitest run apps/daemon/test/daemon.test.ts
pnpm vitest run apps/daemon/test/settings-policy.test.ts
```

The package exposes bin `unagent-daemon` (`./src/main.ts`) and exports `.`
(`src/index.ts`, the test barrel), `./main` (spawn entry) and
`./settings-policy` (restart hash shared with the TUI).

## Start here

- `src/main.ts` — flags `--data-dir`, `--socket`, `--profile`, `--settings`;
  first run writes the settings template and exits non-zero until configured.
- `src/server.ts` — unix socket server: `0700` socket dir, `0600` listener,
  stale-socket removal, one shared `AttachmentRegistry`.
- `src/connection.ts` — RPC method table, `initialize` version gating,
  attach/replay/snapshot, `daemon.status`/`daemon.shutdown`,
  `RESYNC_THRESHOLD`.
- `src/profile.ts` — `BUILTIN_PLUGINS`, `defaultProfile`, `loadProfileFile`.
- `src/settings.ts`, `settings-template.ts`, `settings-write.ts`,
  `model-settings.ts`, `settings-policy.ts`, `agent-settings.ts`,
  `provider-settings.ts`, `mcp-settings.ts`.
- `src/attachments.ts` — attached-session counts behind shutdown protection.

The nine colocated test files under `apps/daemon/test/` cover the daemon
vertical slice plus each settings area and session listing.

## Boundaries and traps

- Wire shapes start in `packages/protocol/src/methods.ts`. For a new method or
  event follow the root `AGENTS.md` §3 vertical slice: contracts → kernel →
  protocol → `connection.ts` → TUI client.
- `apps/daemon/test/daemon.test.ts` boots the real `startServer` through the
  repo-root `test/support/daemon.ts` helper with `FakeModel` and
  `MemorySessionStore`; it does **not** use `defaultProfile`.
- Shutdown enforcement is server-side (`Kernel.bus.canShutdown`, attachment
  counts, force flag). TUI confirmation prompts are UX only; never bypass the
  server gate to make a flow convenient.
- Path rules live in `packages/protocol/src/paths.ts`: `UNAGENT_HOME` or
  `~/.unAgent`; `settings.toml` always resolves from home while dataDir and the
  socket default under home but can be overridden independently.
- This app is the composition root and may depend on kernel, protocol,
  contracts and built-in plugins. The plugins it wires still must not depend on
  kernel or each other.
