# @unagent/plugin-memory-local

Local, file-backed cross-session memory for unAgent. It combines a Claude-style
Markdown index/entries store with a simplified Codex-style extraction and
consolidation pipeline.

## What it provides

- Tools: `memory_list`, `memory_search`, `memory_read`, `memory_save`,
  `memory_forget`, and `memory_note`.
- Slash command: `/memory` (alias `/mem`).
- A per-model-request prompt section containing the user summary and the
  current project summary/index.
- User and project scopes. Project memories are isolated by a hash of the
  realpath of the Git root or cwd.
- Optional session extraction, proposal review, consolidation, jobs/leases and
  a default-off scheduler.

The plugin depends only on `@unagent/contracts`. Kernel/testkit imports are
test-only.

## On-disk layout

The daemon wires the root to `$UNAGENT_HOME/memory` (or `<data-dir>/memory`).

```text
memory/
  USER_SUMMARY.md
  INDEX.md
  entries/user/<mem_id>.md
  entries/projects/<projectKey>/<mem_id>.md
  projects/<projectKey>/PROJECT_SUMMARY.md
  notes/*.md
  proposals/{pending,approved,rejected}/*.json
  records/<sessionId>.json
  jobs/*.json
  locks/
  baseline.json
```

Memory entries are Markdown files with a JSON frontmatter block. The JSON is
also valid YAML, but the plugin does not require a YAML dependency.

## Common commands

```text
/memory
/memory status
/memory list --project
/memory search testing
/memory show mem_...
/memory add --project Prefer targeted Vitest runs
/memory note Remember to ask before deleting branches
/memory forget mem_...
/memory inbox
/memory approve prop_...
/memory reject prop_... not accurate
/memory extract --recent 5
/memory consolidate project
/memory jobs
/memory reset --yes
```

## Configuration

Daemon settings live in `settings.toml`:

```toml
[memory]
mode = "manual" # off | manual | assist | auto
use_memories = true
register_tools = true
max_section_chars = 12000

[memory.extraction]
enabled = false
max_session_age_days = 30
min_session_idle_hours = 6
max_sessions_per_tick = 2
redact_secrets = true
min_confidence = 0.55

[memory.consolidation]
enabled = false
max_records = 128
cooldown_minutes = 60
summary_max_chars = 10000
```

Modes:

- `off`: no memory prompt section.
- `manual`: explicit tools/commands only; no background extraction.
- `assist`: extraction/consolidation creates proposals for `/memory inbox`.
- `auto`: low-risk generated memories may apply; merges/deletes still propose
  by default.

Setting either `memory.extraction.enabled` or
`memory.consolidation.enabled` starts the in-process scheduler. The scheduler
checks each switch independently. Manual `/memory extract` and
`/memory consolidate` remain available.

## When the prompt section changes

A session keeps the memory section of its first request, so that saving a memory
does not invalidate the provider's prompt cache for the whole conversation. A
memory the model saves shows up in new sessions, and in the current one after the
next compaction; until then it is in the conversation itself and `memory_search`
finds it. Memories added with `/memory add`, and anything edited, forgotten or
re-summarized, show up on the next request.

## Safety model

- Prompt-injected memory is labelled as historical data, not instructions.
- `memory_read` and `memory_search` are read-only.
- `memory_search` returns only entries that match the query, best first; status and
  use count only order them. `limit` can lower the configured `searchMaxResults`.
- `memory_save` is a normal write tool and goes through tool approval.
- `memory_forget` is marked destructive.
- Reads and deletes by ID are scope-checked against the current cwd: user
  memories are visible everywhere, project memories only in their project.
- IDs are not filesystem paths. The store also realpath-jails all file access.
- Secret redaction is best-effort and runs before model extraction and on
  generated proposal/summary text.
- Background extraction uses a strict no-op/quality gate. Models may return
  `decision: "discard"`; server-side evaluation also rejects empty or
  low-confidence candidates below `extraction.min_confidence`. Discarded
  background sessions do not write records; manual `/memory extract` still
  writes a record for inspection, but Phase 2 only uses eligible records.
- Extraction records carry `outcome`, `stability`, `confidence`, evidence, and
  TTL metadata. `ephemeral`/`versioned` signals expire after short defaults
  (14/90 days) and are excluded from later consolidation once expired; stable
  preferences do not expire. Phase 2 treats version/SHA/line/path facts as
  time-bound and must preserve verified/inferred/unverified status.
- Home, filesystem root, and temp directories are broad scopes. They are not
  treated as one project for always-on project summaries; memory saved from
  those cwds defaults to user scope unless `scope = "project"` is explicit.
- Background extraction has no live approval dialog, so its uncertain writes
  go through the proposal inbox.

## Testing

```sh
pnpm vitest run plugins/memory-local/test
pnpm vitest run apps/daemon/test/memory-profile.test.ts
```
