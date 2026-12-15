# Daemon RPC, profile, and process lifecycle

This domain owns the headless daemon (`apps/daemon`), its JSON-RPC contract and transport (`packages/protocol`), `settings.toml`/plugin-profile wiring, and the unix-socket and restart-safety machinery. The TypeScript TUI (`apps/tui`) was removed; the Rust client (`apps/tui-rs`) now owns the boundary client: `src/rpc.rs` (JSON-RPC), `src/transport.rs` (Unix socket / Windows pipe), `src/daemon.rs` (ensure/start the daemon) and `src/session_picker.rs`. The detailed `apps/tui/src/*` references later in this page describe the removed TypeScript implementation as design history. The build/settings stale-probe and TTY confirmation restart flow from `daemon-probe.ts`/`daemon-launcher.ts` is not yet ported: the Rust bootstrap starts a daemon only when none is reachable, so restart a stale daemon manually with `pnpm daemon`.

## Capabilities

- Serve kernel sessions, turns, slash commands and approvals over newline-framed JSON-RPC 2.0 on a user-only unix socket.
- Build the default plugin profile from `settings.toml`, or load a trusted JSON profile file.
- Report source/settings staleness and live attached-client counts so a launcher restarts a shared daemon safely.
- Replay or snapshot sessions on attach, resume stored sessions after a daemon restart, and relay subagent events/approvals.

## Entry points and startup

| File / symbol | Responsibility |
| --- | --- |
| `apps/daemon/src/main.ts` | Executable entry. Root `package.json` maps `pnpm daemon` to `node apps/daemon/src/main.ts`; `apps/daemon/package.json` exposes bin `unagent-daemon` and export `./main`. Parses `--data-dir`, `--socket`, `--profile`, `--settings`; loads settings/profile; calls `createKernel` then `startServer`; SIGTERM/SIGINT run `server.close()` + `kernel.dispose()`. |
| `apps/daemon/src/server.ts` | `startServer` / `DaemonServer`. Creates the socket dir (`0700`), refuses when `canConnect(socketPath)` already succeeds, removes only a stale socket path, `chmod 0600` the listener, and owns one shared `AttachmentRegistry`. Each socket gets `LineDecoder` -> `RpcPeer` -> `ClientConnection`. |
| `apps/daemon/src/connection.ts` | `ClientConnection`: the per-connection method table, `initialize` handshake, session subscriptions and subagent relays, attach replay/snapshot, `daemon.status`/`daemon.shutdown` gate. Exports `SERVER_CAPABILITIES`, `RESYNC_THRESHOLD` (`1_000`), `DaemonControl`, `DEFAULT_CONTROL`. |
| `apps/daemon/src/profile.ts` | `defaultProfile(dataDir, settings)`, `BUILTIN_PLUGINS`, `loadProfileFile`, `modelEntries`. |
| `apps/daemon/src/settings.ts` | `Settings`, `loadSettings`, `parseSettings`, `applyEnvOverrides`. Writes the settings template on first run (`0600`), migrates a legacy `settings.json`, and emits mode/`allow-all` warnings. When `loadSettings` returns `status: 'created'`, `main.ts` prints a configure/set-api-key hint and exits non-zero via `exitWith` before `createKernel`/`startServer`, so first run never serves. |
| `apps/daemon/src/model-settings.ts` | `selectedModel(settings)`, `readModels`, `ModelEntry`, `DEFAULT_CONTEXT_WINDOW` (`1_000_000`), `PLACEHOLDER_KEY`. |
| `apps/daemon/src/settings-policy.ts` | Classifies which settings keys do **not** require a restart and computes the restart hash (below). Exported to the TUI via the `@unagent/daemon/settings-policy` subpath. |
| `apps/daemon/src/attachments.ts` | `AttachmentRegistry`: counts connections attached to sessions (below). |

Supporting settings modules: `settings-template.ts` (TOML template), `settings-write.ts` (`writeSelectedModel`, `selectedModelTarget`), `agent-settings.ts` (`agentCatalog`), `provider-settings.ts`, `mcp-settings.ts`. `apps/daemon/src/index.ts` is the library/test export barrel; it does not start a listener.

## Home, dataDir, and socket paths

`packages/protocol/src/paths.ts` defines `unagentHome()` (`$UNAGENT_HOME`, else `~/.unAgent` via `HOME_DIR_NAME`), `settingsPath(home)` = `home/settings.toml`, and `defaultSocketPath(dataDir)` = `dataDir/daemon.sock`.

In `apps/daemon/src/main.ts`: `home = unagentHome()`; `dataDir = resolve(--data-dir ?? home)`; socket = `resolve(--socket ?? defaultSocketPath(dataDir))`; settings file = `resolve(--settings ?? settingsPath(home))`. The settings file always resolves from `home`, while sessions/plugins/socket use `dataDir`. The TUI (`apps/tui/src/main.ts`) computes the same default socket from `unagentHome()`, launches entry `@unagent/daemon/main` with only `--socket <path>`, and appends daemon output to `<home>/daemon.log`.

## RPC method vertical slice

1. **Wire contract** — `packages/protocol/src/methods.ts`: the `Methods` map (params/result per request), the `Notifications` map, `MethodName`/`NotificationName`, `PROTOCOL_VERSION` (`1`) and `SUPPORTED_VERSIONS` (`readonly number[] = [1]`), `Capability`, `ServerInfo`, `AttachResult`. Add or change wire shapes here first.
2. **Framing / transport** — `packages/protocol/src/peer.ts`: `RpcPeer` is a symmetric JSON-RPC 2.0 endpoint writing one `JSON.stringify(message) + '\n'` frame; `LineDecoder` reassembles newline frames and buffers partial lines; `RemoteError` also lives here (`peer.ts:22`) and is re-exported from the barrel. `packages/protocol/src/errors.ts` defines `RpcError`, `toRpcError` and the wire `ErrorKind`/`ERRORS` kinds; `packages/protocol/src/client.ts` defines `typedClient`; `packages/protocol/src/socket.ts` defines `canConnect`. Barrel: `packages/protocol/src/index.ts`.
3. **Daemon handler** — `ClientConnection.methods` in `apps/daemon/src/connection.ts` has one entry per method. `handle` requires a successful `initialize` first (`not_initialized`), rejects unknown methods (`method_not_found`), and validates params with readers from `packages/protocol/src/params.ts`. `initialize` checks `protocolVersion` against `SUPPORTED_VERSIONS` and returns `server` (`ServerInfo`) plus `SERVER_CAPABILITIES`.
4. **Kernel command/event** — handlers call `Kernel.bus`, the `CommandBus` from `packages/kernel/src/bus/command-bus.ts` (wired in `packages/kernel/src/kernel.ts`): `create`, `read`, `resume`, `submit`, `interrupt`, `listCommands`, `runCommand`, `status`, `canShutdown`, `approve`. `attach()` subscribes to a session and forwards updates as `session.event` / `session.delta` / `session.compact` / `session.reasoning`. Subagent tree changes and child-log relays become `agent.changed` / `agent.event` through `kernel.sessions.tree`.
5. **Projection / replay** — there is no separate protocol projection module. `attach()` returns logged events after `afterSeq`, or `snapshot: projectSnapshot(events, state)` from `packages/kernel/src/session/snapshot.ts` when `forceSnapshot` is set or `lastSeq - afterSeq > RESYNC_THRESHOLD`. The returned shape is the protocol `AttachResult`.
6. **TUI client boundary** — `apps/tui/src/session-client.ts` `SessionClient` owns the long session socket: `initialize`, then `session.create` or `session.resume`, auto-reconnect, seq-dedup exactly-once `apply`, buffering of notifications that race the attach reply, and typed callbacks (`onEvent`, `onSnapshot`, `onDelta`, subagents, commands). The short control/probe connection is `probeDaemon` in `apps/tui/src/daemon-probe.ts`. How these callbacks feed TUI state/rendering is owned by the TUI domain.

Method inventory is the `Methods` interface itself; current groups are session lifecycle/list, turn submit/interrupt, command list/run, daemon status/shutdown, `agent.history`, and `approval.respond`.

## `defaultProfile` plugin registration

`defaultProfile(dataDir, settings)` in `apps/daemon/src/profile.ts` returns an **ordered** `PluginEntry[]`: JSONL store at `join(dataDir, 'sessions')`, local plugin store at `join(dataDir, 'plugins')`, node plugin runner, optional model-source discovery, `mainModel(settings)`, `approvalClient` with `settings.approval`, validator, fs/shell/web/plan tools, `commandsCore`, `mcpClient`, `packagesLocal`, `loopDefault`, `compaction`, `workspaceLocal`, `promptDefault`, `multiagentDefault`.

Cautions when registering a built-in plugin:

- Add the workspace dependency to `apps/daemon/package.json`, import the plugin, and add it to `BUILTIN_PLUGINS` (the name -> definition map used by profile JSON `use` and settings model references). Add it to `defaultProfile` too if it should be on by default, in the correct order.
- Order is load-bearing: the file explicitly places `mcpClient` before `packagesLocal` because a package's `.mcp.json` servers are handed to the MCP hub during apply.
- Respect layering from `AGENTS.md`: plugins depend on `@unagent/contracts`, never on `@unagent/kernel` or another plugin package.
- `--profile <file>` uses `loadProfileFile` (`{ "plugins": [{ "use": "name" | "./mod.ts", "config": {} }] }`) instead of settings and `defaultProfile`. Named entries resolve through `BUILTIN_PLUGINS`; path entries are trusted operator code imported relative to the profile. Profile mode reports `ServerInfo.settings = null` and leaves the startup model/session config empty.

## Settings reload vs restart hash

`settings.toml` keys are snake_case on disk and camelCase on the `Settings` type. `loadSettings` parses/validates through the focused modules above; `applyEnvOverrides` honors `UNAGENT_MODEL_BASE_URL`, `UNAGENT_MODEL`, and `UNAGENT_API_KEY_ENV` for one-off runs. `/model` switches are written back to `[selected_model]` by `writeSelectedModel(file, target, effort?)`, which rewrites model identity and `reasoning_effort` in one atomic write: a non-empty string sets it; `null` (`/model … --default`) or omitted `undefined` (a model switch with no effort choice) both remove any existing effort line. That matches `ModelSwitcher.commit` assigning `effortValue = effort` on every switch, so a restart cannot re-pin the previous model's level onto the new one. Never write effort into a standalone `[model]` table on the provider/new format: an effort-only stub there fails `readModel` with `model.base_url is required` and bricks daemon startup. `main.ts` passes the parsed `selectedEffort` as kernel `initialEffort`, which seeds the `ModelSwitcher` state of fresh depth-0 sessions only when their log has no `model/changed` event (a logged switch, including an explicit `null` reset, wins on resume; child sessions do not inherit it); then `rememberModel` recomputes both hashes so the daemon does not flag its own write as an external change.

- **Build hash** — `computeBuildId(repoRoot)` in `packages/protocol/src/build.ts` returns a 16-char sha256 over sorted `.ts` files plus `package.json` under `packages`, `plugins`, `apps/daemon` (skipping `node_modules`, `test`, `.git`) and `pnpm-lock.yaml`. The daemon reports it in `ServerInfo.build`; the TUI computes it from the same checkout and compares in `staleReasons`.
- **Settings hash** — `hashText` (same file) is a 16-char sha256 of the whole settings file for `ServerInfo.settings.hash`. `restartRequiredSettingsHash(path)` in `apps/daemon/src/settings-policy.ts` hashes `restartRequiredSettingsText`, which deletes the keys in `SESSION_RELOADABLE_SETTING_PATHS` (`agent.max_script_calls`, `agent.script_hint_after`) and stable-stringifies the rest, so TOML comments/order do not affect it. It returns `null` when the file cannot be read/parsed. Other keys, including `agent.max_steps` and approval/model config, stay restart-required.
- **Session-reloadable script limits** — `main.ts` passes `session: resolveSessionConfig` to `createKernel`; this thunk re-reads settings for each **new** session and maps `max_script_calls` -> `maxScriptCalls` and `script_hint_after` -> `scriptHintEvery`. Already-running sessions keep `startupSessionConfig` (which also carries `maxContextTokens` from the selected model). The values are captured in the `session/created` event's `runtimeConfig`.
- **Client comparison** — `staleReasons` in `apps/tui/src/daemon-probe.ts` flags build mismatch and settings drift. When a server omits `restartHash` (older daemon), it falls back to re-hashing the whole file against `ServerInfo.settings.hash`, preserving the conservative restart behavior.

## Attachments and launcher restart safety

`AttachmentRegistry` (`apps/daemon/src/attachments.ts`) maps `connectionId -> Set<SessionId>` with `attach`, `detachConnection`, `clientCount` (distinct connections attached to at least one session) and `attachmentCount`. `server.ts` constructs one registry and passes the incrementing socket id into `ClientConnection`. A connection is counted only when `attach()` creates its first session subscription; `ClientConnection.close()` calls `detachConnection`. Short control probes that never attach to a session are therefore not counted.

Server-side gate in `connection.ts`:

- `daemon.status` returns `kernel.bus.status(...)` plus `attachedClients: attachments.clientCount`.
- `daemon.shutdown` without `force: true` declines (`{ accepted: false, activeTurns, attachedClients }`) when `clientCount > 0`. If accepted, it calls `kernel.bus.canShutdown` and runs `control.shutdown` after a `20 ms` delay so the reply reaches the socket first.

TUI orchestration boundary (TUI domain owns UI copy/prompts):

- `apps/tui/src/daemon-probe.ts` `probeDaemon` opens a short JSON-RPC socket, sends `initialize` as client `unagent-launcher`, reads capabilities/`daemon.status`, and resolves a `DaemonProbe` exposing `shutdown(reason, force?)` (plus status/turn readers and `close`); the same module exports the pure `staleReasons(server, expectedBuild)` comparison that `daemon-launcher.ts` imports separately.
- `apps/tui/src/daemon-launcher.ts` `ensureDaemon` is the single entry: if `canConnect` is false it spawns; otherwise it probes and, only when `staleReasons` is non-empty, plans a stop. `startDaemon` spawns `process.execPath [entry, ...args]` with `detached: true`, `child.unref()`, stdio appended to the log, waits up to `timeoutMs` (`10_000`) for `canConnect`, and on early exit rejects with the new log tail.
- Stop planning: idle daemons take the RPC path; if `attachedClients > 0`, `confirmAttachedClients` must approve and the request uses `force: true`. Busy daemons wait `busyWaitMs` (`15_000`) for `activeTurns` to reach zero while refreshing client count, then ask `confirmInterrupt` before a signal stop; declining returns `{ status: 'stale', ... }` and leaves the old daemon running.
- `apps/tui/src/daemon-process.ts` locates the pid via reported `server.pid` or `findDaemonPid` (`lsof -t <socket>` filtered by a `ps` command line containing `apps/daemon/src/main.ts`, so connected clients are not mistaken for the daemon), and `stopDaemonProcess` sends SIGTERM then SIGKILL after `5 s`.
- `apps/tui/src/main.ts` wires both confirmation callbacks to a TTY `y/N` prompt via `askYesNo`; on non-TTY stdin they resolve false, so piped/scripted launches never interrupt turns or kick attached TUIs. The server-side `daemon.shutdown` check remains the enforcement boundary even if a caller skips the prompt.

## Tests

- Daemon package tests live in `apps/daemon/test/`; run the protocol vertical slice with `pnpm vitest run apps/daemon/test/daemon.test.ts`. Sibling files cover `settings`, `settings-policy`, `settings-write`, `model-entries`, `provider-settings`, `agent-settings`, `mcp-settings`, and `session-list`.
- `daemon.test.ts` boots the real `startServer` through `startTestDaemon` in `test/support/daemon.ts` on a temp socket, but builds the kernel from a small test plugin set with `FakeModel` and `MemorySessionStore` — **not** `defaultProfile`. It covers socket mode `0600`, initialize/version gating, attached-client counting and shutdown protection, streaming/interrupt, disconnect-survives-turn plus seq replay, concurrent approval responses, subagent `agent.changed`, and restart resume/resync snapshots.
- `settings-policy.test.ts` pins which TOML keys are ignored by the restart hash (`max_script_calls`, `script_hint_after`) versus retained (`max_steps`, approval).
- Launcher/probe orchestration and confirmation behavior were tested on the removed TypeScript TUI side in `apps/tui/test/daemon-launcher.test.ts` (that tree and its tests no longer exist); the Rust client now owns the boundary under `apps/tui-rs` (see its README, including the rendering/caret section). The Daemon RPC domain owns timeout and shutdown safety semantics, including attachment counts, `canShutdown`, force shutdown, and the server-side enforcement boundary; the TUI domain owns confirmation copy, TTY behavior, and prompt/menu UX.

## Change surfaces

| Scene | Read / touch when |
| --- | --- |
| Add or change an RPC method or notification | `packages/protocol/src/methods.ts`, then `apps/daemon/src/connection.ts` handler -> `Kernel.bus` / session events, then `apps/tui/src/session-client.ts`; add a `Capability` if old clients must gate on it. |
| Change framing, errors, or protocol version | `packages/protocol/src/peer.ts`, `errors.ts`, `methods.ts` version constants; both daemon and TUI peers share this package. |
| Change startup flags, `ServerInfo`, or control hooks | `apps/daemon/src/main.ts`, `server.ts`, `connection.ts` (`initialize`/`DaemonControl`), `methods.ts` `ServerInfo`, `apps/tui/src/daemon-probe.ts` and `daemon-launcher.ts`. |
| Add a built-in/default plugin or reorder the profile | `apps/daemon/src/profile.ts` (`BUILTIN_PLUGINS` + `defaultProfile`) and `apps/daemon/package.json`. |
| Add or validate a `settings.toml` key | `apps/daemon/src/settings.ts` or the matching `settings-*.ts` / `*-settings.ts`, `settings-template.ts`; touch `settings-policy.ts` and `main.ts` `resolveSessionConfig` if the key is session-reloadable. |
| Change build/settings staleness or restart prompts | `packages/protocol/src/build.ts`, `apps/daemon/src/settings-policy.ts` + `main.ts` info assembly, `apps/tui/src/daemon-probe.ts` `staleReasons`, `daemon-launcher.ts`. |
| Change attachment counting or shutdown safety | `apps/daemon/src/attachments.ts`, `connection.ts` `daemon.status`/`daemon.shutdown`, `server.ts` wiring, `apps/tui/src/daemon-launcher.ts` / `daemon-process.ts`. |
| Change home/dataDir/socket/log locations | `packages/protocol/src/paths.ts`, `apps/daemon/src/main.ts`, `apps/tui/src/main.ts`. |
| Change snapshot projection or replay threshold | `packages/kernel/src/session/snapshot.ts`, `connection.ts` `attach` / `RESYNC_THRESHOLD`, `SessionClient` snapshot handling. |

## Update triggers

Update this document when:

- a method, notification, capability, error kind, or the protocol version changes in `packages/protocol/src/methods.ts`;
- a new daemon entry module or CLI flag is added, or `ServerInfo`/`DaemonControl` changes;
- a plugin is added to or reordered in `defaultProfile` / `BUILTIN_PLUGINS`;
- a settings key is added, renamed, or reclassified between restart-required and session-reloadable in `settings-policy.ts`;
- the build-id source roots or hash inputs in `packages/protocol/src/build.ts` change;
- attachment semantics or the `daemon.shutdown` / launcher confirmation / signal fallback flow changes;
- `UNAGENT_HOME`, dataDir, socket, or log path rules change in `packages/protocol/src/paths.ts`.

For a vertical-slice change, run the targeted daemon file plus `pnpm typecheck` and `pnpm lint`; cross-process/protocol changes should finish with `pnpm check` per `AGENTS.md`.
