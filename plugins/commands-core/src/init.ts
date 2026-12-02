import type { CommandDefinition } from '@unagent/contracts';

/**
 * The model-driven repository knowledge harness workflow. `/init` only submits
 * this prompt; the model inspects the repository and writes files with its
 * normal, approval-gated file tools, so this command never touches disk itself.
 */
export const KNOWLEDGE_INIT_PROMPT = `Set up a repository-level, cross-vendor routing agent-knowledge harness for this project. Work model-driven: inspect the repository first, then create or update the files yourself with the usual file tools; every write keeps its normal approval and safety checks. Optimize for a concise always-loaded root plus routed, progressively disclosed docs - not one large manual.

## 1. Inspect before writing

Discover the real project shape and verify every command you document:

- Package manager and workspace layout: package.json scripts and dependencies, pnpm-workspace.yaml or equivalents, lockfile, and the packages/apps/plugins/modules that exist.
- Toolchain: language and runtime versions, TypeScript config, linters/formatters, test runner, build tasks, and CI workflows.
- Existing agent/knowledge material: root and nested AGENTS.md, CLAUDE.md, .agents/, .agents-flow/, docs/, README, CONTRIBUTING and ADR directories.

Read the config files and, when practical, run the candidate commands. Only document commands, paths, packages and checks you have verified are real; never invent scripts.

## 2. Use parallel agents for non-trivial repositories

- First do a quick main-agent workspace inventory: workspace manager, package/app/domain boundaries, candidate commands, and existing knowledge files.
- For a medium or large monorepo, dispatch parallel read-only research subagents by packages, apps, or domains. Give each agent one boundary; it must verify local commands, paths, and traps and return a concise owner-doc draft or structured, anchored findings.
- Then dispatch a reviewer subagent by default to check duplication, broken links, unverifiable anchors, command authenticity, and omitted vertical slices. If the operator agent catalog exposes models/presets, you may use \`start_agent\` to launch a collaborating agent for this review instead.
- The main agent deduplicates, normalizes format, writes files, and updates the root routing table. Do not have multiple agents edit the root concurrently.
- Close temporary research/reviewer agents with agent_close as soon as their output is integrated; before summarizing, call agent_list and close any leftovers.
- A small repository can be handled directly; do not spawn agents merely for form.

## 3. Merge with existing knowledge

- If AGENTS.md, CLAUDE.md, .agents/ or .agents-flow/ already exist, reconcile and extend them in place. Search for the existing home of each fact and merge/update before adding a new entry.
- Never create a parallel knowledge base that duplicates or contradicts the existing one. Move bulky detail into routed docs and leave links from the root instead of copying.
- If another directory (for example an established .agents-flow/ tree) is already the maintained home, keep that convention and add the routing and compatibility files around it rather than spawning a competing .agents/ tree.

## 4. Default layout

- Root \`AGENTS.md\`: the only always-loaded file, kept concise (roughly 120-220 lines, with the exact budget owned by .agents/CONTRIBUTING.md). It carries the project summary, verified install/dev/build/typecheck/lint/test commands, safety and architecture boundaries, and a routing table keyed by touched path and keywords that points to .agents/ docs and nested AGENTS.md files.
- \`.agents/CONTRIBUTING.md\`: knowledge ownership and maintenance rules - where each kind of fact belongs, document templates, size budgets, and a write/update checklist.
- Create the rest only when there is real, verified content for it:
  - \`.agents/domains/<area>/index.md\` (plus focused scene pages) for a genuine product/domain surface;
  - \`.agents/runbooks/<scenario>.md\` for real operational or troubleshooting procedures;
  - \`.agents/adr/NNNN-slug.md\` for decisions that deserve an ADR;
  - \`.agents/contexts/...\` for business terminology and context maps.
  Do not create empty directories, empty index files, or placeholder docs just to complete a skeleton.
- Important packages, apps or plugins may receive a short nested \`AGENTS.md\` with local commands, start-here paths, traps and boundaries; keep it brief and link to .agents/ for cross-cutting knowledge.

## 5. Cross-vendor compatibility

- unAgent natively discovers and layers AGENTS.md files (git root to cwd, plus the user-global AGENTS.md), so AGENTS.md is the source of truth.
- When CLAUDE.md does not exist and the platform is POSIX, create CLAUDE.md as a relative symlink to AGENTS.md (from the repository root, for example \`ln -s AGENTS.md CLAUDE.md\`).
- On Windows, or wherever symlinks are unsuitable, either skip CLAUDE.md or write a one-line pointer: \`@AGENTS.md\`.
- A pre-existing, real CLAUDE.md must never be silently overwritten or replaced by a symlink. Merge shared guidance into AGENTS.md and leave that file intact, or explicitly propose the pointer change for approval.

## 6. Knowledge rules to encode and obey

- One fact, one home. Link, never copy: other documents link to the owner instead of restating the fact.
- Progressive disclosure: the root keeps only commands, boundaries, an architecture summary and routes; details live one link away and are read on demand.
- Route by touched path first and keywords second; the root routing table maps each area/path to its owning document.
- Every durable fact needs a verifiable anchor: a repository path, a grep-able symbol, a runnable command, or an ADR link.
- Write in the present tense. Do not record dates, authors, MR/PR numbers, branch/rollout status, progress notes or maintenance history.
- Code comes first: when documentation conflicts with the code, correct the documentation in the same change.
- Write an ADR only when a decision is hard to reverse, genuinely surprising, or involved a real trade-off; number it \`.agents/adr/NNNN-slug.md\` using the next free number.
- Prose language follows the repository and its existing documentation; keep commands, paths and symbol names literal.

## 7. Verify and finish

- Re-read every created or edited file; remove duplication and stale claims, and check that all relative links resolve and every documented command exists.
- Run the repository's whitespace/end-of-file checks and the verification appropriate to the scope - targeted tests at minimum, and the full typecheck/lint/test/check workflow when the change warrants it.
- Summarize what was created or merged, which existing files were deliberately left untouched, and the verification commands and results.

If a "## Requested focus" section is appended below, prioritize that area's routes and knowledge while still delivering the root AGENTS.md, .agents/CONTRIBUTING.md and the compatibility setup.`;

/**
 * `/init [focus]` starts the repository knowledge harness workflow. Selecting
 * it runs immediately; an optional focus narrows the model's investigation.
 */
export const initCommand: CommandDefinition = {
  name: 'init',
  aliases: ['knowledge-init'],
  description: 'Create a concise AGENTS.md plus a routed .agents/ repository knowledge harness',
  argumentHint: '[focus]',
  selection: 'run',
  async run(ctx) {
    const focus = ctx.args.trim();
    const prompt = focus === ''
      ? KNOWLEDGE_INIT_PROMPT
      : `${KNOWLEDGE_INIT_PROMPT}\n\n## Requested focus\n\n${focus}`;
    await ctx.session.submit(prompt);
    return { actions: [] };
  },
};
