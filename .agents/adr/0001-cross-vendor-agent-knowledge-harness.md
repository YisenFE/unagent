# 1. Cross-vendor repository knowledge harness

Status: Accepted

## Context

Different coding agents discover project instructions through different filenames and conventions: `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, vendor rule directories and `SKILL.md` metadata. unAgent already loads the layered `AGENTS.md` chain and user-global `~/.agents/AGENTS.md`, while installed packages provide progressive disclosure through `SKILL.md`.

A large monorepo's `.agents-flow` system showed the value of a small always-loaded entry plus routed domain, package, runbook and ADR documents. It also showed the cost of vendor-specific projection machinery and parallel knowledge trees. unAgent needs a default way to help users create this harness without adopting every vendor-specific integration.

## Decision

Use the cross-vendor core of that pattern:

- root `AGENTS.md` is the concise always-loaded entry and router;
- `.agents/CONTRIBUTING.md` owns knowledge placement, templates and quality rules;
- detailed domain, runbook, context and ADR documents live under `.agents/` and are read on demand;
- important packages may have short local `AGENTS.md` files;
- `CLAUDE.md` may be a relative symlink to `AGENTS.md` for compatibility, but unAgent does not parse Claude-specific syntax;
- the built-in `/init [focus]` command submits a model-driven prompt that inspects the repository and writes through normal approval-gated file tools;
- for non-trivial repositories, `/init` fans read-only research out to parallel subagents and dispatches a reviewer subagent by default; when the operator agent catalog exposes models/presets, `start_agent` may launch a collaborating review agent before integration.

## Considered options

- Put everything in one large root `AGENTS.md` — rejected because always-loaded context grows quickly and adherence declines.
- Add first-class parsers for every vendor filename and import dialect — rejected because it creates priority, duplication and test-matrix complexity; the model only needs the resulting instructions.
- Copy a vendor-specific `.agents-flow` layout and its `.agents-<type>` switcher wholesale — rejected because multiple context types, projection hooks and vendor-specific integrations are not needed by default.
- Make `/init` write files directly from the command — rejected because command-side filesystem writes would bypass the normal tool approval and sandbox path.

## Consequences

New repositories get one source of truth with optional vendor compatibility and clear progressive-disclosure routes. The root stays small while detailed knowledge remains discoverable. Empty speculative directories are discouraged; zones appear only when real documents justify them.

The prompt and documents are guidance, not enforcement. Approval, sandboxing and path policies remain the security boundary. Future work can add project `.agents/skills` discovery, path-triggered `.agents/rules`, JIT loading of deeper `AGENTS.md` files and an `/instructions` diagnostic command.
