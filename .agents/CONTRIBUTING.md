# Agent knowledge contribution guide

This file owns how unAgent's repository-level agent knowledge is organized and maintained. The root [`AGENTS.md`](../AGENTS.md) remains the concise always-loaded entry point; this document is read when creating, moving or expanding routed knowledge.

## Layout

| Knowledge | Home |
| --- | --- |
| Commands, boundaries, architecture map, default conventions | `AGENTS.md` |
| Knowledge ownership, templates and maintenance checklist | `.agents/CONTRIBUTING.md` |
| Cross-package/product domain maps and change-surface scenes | `.agents/domains/<area>/index.md` |
| Troubleshooting/runbook procedures | `.agents/runbooks/*.md` |
| Hard-to-reverse, surprising, real-trade-off decisions | `.agents/adr/NNNN-kebab-slug.md` |
| Business/operator terminology and synonyms | `.agents/contexts/<context>/CONTEXT.md` |
| Package-local commands, traps and conventions | `<package>/AGENTS.md` |
| Reusable task workflows and resources | `.agents/skills/<name>/SKILL.md` (auto-discovered with `skills/` and `.claude/skills/`; exposed as `project:<name>` commands for the session) |

Do not create empty directories or placeholder indexes. Create the first real document that justifies a zone.

### Size budgets

- Root [`AGENTS.md`](../AGENTS.md): around 120-220 lines; keep only always-useful guidance and routes.
- Package-local `AGENTS.md`: normally below 180 lines; move long procedures and domain detail behind links.
- Domain scene pages: split by actual change surface, not by directory or file count.

## Writing rules

- One fact, one home. Link to the owner instead of copying.
- Search for an existing owner before adding a new file. Prefer keep, update, merge, split or retire over append.
- Keep the root concise. Put long procedures and domain detail one link away.
- Route by touched path first and descriptive keywords second.
- Every durable claim needs a verifiable anchor: a repository path, grep-able symbol, runnable command, test file or ADR link.
- Write current-state guidance. Do not add dates, authors, PR/MR numbers, rollout status, progress logs or maintenance history.
- Do not restate facts that TypeScript types, package scripts or nearby code already make obvious. Capture boundaries, workflows and non-obvious traps.
- If documentation and code disagree, trust code and update the owning document in the same change.
- Use English for code-oriented docs. Keep user-facing Chinese discussion out of durable repository guidance unless the material is explicitly Chinese-language context.

## Document shapes

### Domain index

Use `.agents/domains/<area>/index.md` for a surface spanning multiple packages:

- one-sentence scope
- capabilities
- canonical packages and paths
- scene table: scene | read when
- update triggers

A scene owns one change surface. Split by actual change surface, not file count.

### Package AGENTS.md

Use a short package-local `AGENTS.md` when a package has non-obvious commands, entry points, boundaries or traps:

- purpose
- owns / does not own
- start-here files
- local commands/tests
- local conventions and traps as short summaries, not full prose
- links to owning domain docs, which stay the authoritative long-form owner

Normally stay below 180 lines; shorter is better. When a nested guide and a
domain index both mention the same trap, expand or change it in the domain
index and leave at most a one-line reminder plus link in the nested guide.

### ADR

Use `.agents/adr/NNNN-slug.md` only when the decision is:

1. hard to reverse,
2. surprising to future readers, and
3. the result of a real trade-off.

Include the context, considered options and consequences. Do not use ADRs for ordinary implementation plans or temporary research.

### Runbook

Use `.agents/runbooks/<scenario>.md` for “X is broken / how do I safely do Y” procedures. Start with symptoms, then exact diagnostic commands, safe actions, verification and cleanup.

## Compatibility

- unAgent natively loads the layered `AGENTS.md` chain and `~/.agents/AGENTS.md`.
- `CLAUDE.md` at the repository root is a relative symlink to `AGENTS.md`, giving other tools one shared source of truth.
- Do not replace a real user-owned `CLAUDE.md` with a symlink without explicit approval.
- Vendor-specific syntax such as Claude imports or Cursor rules is not part of unAgent's core loader unless product policy changes.

## Verification checklist

Before finishing a knowledge change:

1. Every documented command was checked against `package.json`, CI config or actual execution.
2. Every path/link resolves, and links do not point to ignored local `docs/` as if they were team-published files.
3. There is no duplicated owner, progress narrative, date/PR log or empty placeholder tree.
4. Whitespace checks pass: `git diff --check`.
5. Keep knowledge in the same change as code: when behavior, paths, commands or test entry points change (including deleting tests or files), update the owning `AGENTS.md`, domain index or runbook in the same commit, then grep the docs for the old anchor so no link or example command points at a removed file.
6. For code/template changes, run the targeted Vitest file plus `pnpm typecheck` and `pnpm lint`; use `pnpm check` for cross-package behavior.

The built-in `/init [focus]` command submits the default harness-creation prompt and is the fastest way to generate this layout in another repository.
