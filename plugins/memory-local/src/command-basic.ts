import { getAccessibleEntry } from './access.ts';
import { MEMORY_MODES } from './config.ts';
import { commandProject } from './command-project.ts';
import { formatEntryDetail, formatEntryLine, formatProposal, memoryMenu, menuResult, print, USAGE } from './command-support.ts';
import type { MemoryAction, MemoryCommandDeps } from './command-types.ts';
import { searchEntries } from './search.ts';

const textOf = (parsed: { positional: string[] }): string => parsed.positional.join(' ').trim();

export const basicActions = (deps: MemoryCommandDeps): Record<string, MemoryAction> => ({
  '': async (_parsed, _ctx) => menuResult(memoryMenu(await deps.store.proposals.listPending())),
  menu: async () => menuResult(memoryMenu(await deps.store.proposals.listPending())),

  status: async () => {
    const [entries, pending, jobs] = await Promise.all([
      deps.store.entries.list(), deps.store.proposals.listPending(), deps.store.jobs.list(),
    ]);
    const active = entries.filter((entry) => entry.status === 'active').length;
    return print([
      'Local memory status',
      `dir: ${deps.config.dir}`,
      `mode: ${deps.config.mode}; useMemories=${deps.config.useMemories}; tools=${deps.config.registerTools}`,
      `entries: ${entries.length} total, ${active} active; pending proposals: ${pending.length}; jobs: ${jobs.length}`,
      `extraction.enabled=${deps.config.extraction.enabled}; scheduler.enabled=${deps.config.scheduler.enabled}; redactSecrets=${deps.config.redactSecrets}`,
    ].join('\n'));
  },

  list: async (parsed, ctx) => {
    const { project } = await commandProject(ctx);
    const entries = await deps.store.entries.list();
    const visible = entries.filter((entry) => {
      if (parsed.user) return entry.scope === 'user';
      if (parsed.project) return entry.scope === 'project' && entry.projectKey === project.projectKey;
      return entry.status === 'active' && (entry.scope === 'user' || entry.projectKey === project.projectKey);
    }).slice(0, 100);
    if (visible.length === 0) return print('No memory entries. Use /memory add <text> or /memory extract.');
    return print(visible.map(formatEntryLine).join('\n'));
  },

  search: async (parsed, ctx) => {
    const query = textOf(parsed);
    if (!query) return print('usage: /memory search <query...>');
    const { project } = await commandProject(ctx);
    const entries = await deps.store.entries.list();
    const scoped = parsed.user ? entries.filter((entry) => entry.scope === 'user')
      : parsed.project ? entries.filter((entry) => entry.projectKey === project.projectKey)
      : entries.filter((entry) => entry.scope === 'user' || entry.projectKey === project.projectKey);
    const hits = searchEntries(scoped, { query, limit: deps.config.searchMaxResults });
    if (hits.length === 0) return print(`No memories matched: ${query}`);
    return print(hits.map((hit) => `${hit.score} ${formatEntryLine(hit.entry)}`).join('\n'));
  },

  show: async (parsed, ctx) => {
    const id = parsed.positional[0];
    if (!id) return print('usage: /memory show <id>');
    const { project } = await commandProject(ctx);
    try {
      const entry = await getAccessibleEntry(deps.store.entries, id, project.projectKey);
      return print(formatEntryDetail(entry));
    } catch (error) {
      return print(`memory: ${error instanceof Error ? error.message : String(error)}`);
    }
  },

  add: async (parsed, ctx) => {
    const text = textOf(parsed);
    if (!text) return print('usage: /memory add [--user|--project] <text...>');
    const scope = parsed.user ? 'user' : 'project';
    const { project } = await commandProject(ctx);
    const firstLine = text.split('\n')[0] ?? 'Memory';
    const entry = await deps.store.entries.create({
      scope,
      ...(scope === 'project' ? { projectKey: project.projectKey } : {}),
      title: firstLine.slice(0, 80),
      body: text,
      source: { kind: 'manual' },
    });
    return print(`saved ${entry.id} (${scope}${scope === 'project' ? `:${project.projectKey}` : ''})`);
  },

  forget: async (parsed, ctx) => {
    const id = parsed.positional[0];
    const { project } = await commandProject(ctx);
    if (!id && parsed.purge) {
      const removed = await deps.store.entries.purgeArchivedOlderThan(deps.config.maxUnusedDays, Date.now(), project.projectKey);
      return print(removed.length === 0 ? 'No accessible archived memories were old enough to purge.' : `purged ${removed.length} archived memor${removed.length === 1 ? 'y' : 'ies'}: ${removed.join(', ')}`);
    }
    if (!id) return print('usage: /memory forget <id> [--purge] or /memory forget --purge to remove expired accessible archived entries');
    try {
      await getAccessibleEntry(deps.store.entries, id, project.projectKey);
    } catch (error) {
      return print(`memory: ${error instanceof Error ? error.message : String(error)}`);
    }
    const result = await deps.store.entries.forget(id, parsed.purge);
    return print(result.purged ? `purged ${result.id}` : `archived ${result.id}; use --purge to delete permanently`);
  },

  mode: async (parsed) => {
    const mode = parsed.positional[0]?.toLowerCase();
    if (!mode) return print(`current mode: ${deps.config.mode}; usage: /memory mode <${MEMORY_MODES.join('|')}>`);
    if (!(MEMORY_MODES as readonly string[]).includes(mode)) return print(`unknown mode "${mode}"; expected ${MEMORY_MODES.join('|')}`);
    deps.config.mode = mode as typeof deps.config.mode;
    return print(`Memory mode is now "${deps.config.mode}" for this daemon session; set [memory] mode in settings.toml to persist.`);
  },

  note: async (parsed, ctx) => {
    const text = textOf(parsed);
    if (!text) return print('usage: /memory note [--project] <text...>');
    const scope = parsed.project ? 'project' : 'user';
    const { project } = await commandProject(ctx);
    const note = await deps.store.notes.save(text, {
      scope,
      ...(scope === 'project' ? { projectKey: project.projectKey } : {}),
    });
    return print(`saved ${scope} note ${note.id} to ${note.file}`);
  },

  inbox: async () => {
    const pending = await deps.store.proposals.listPending();
    if (pending.length === 0) return menuResult(memoryMenu([]), 'Inbox is empty.');
    return menuResult(memoryMenu(pending), pending.map(formatProposal).join('\n'));
  },

  approve: async (parsed) => {
    const id = parsed.positional[0];
    if (!id) return print('usage: /memory approve <proposalId>');
    const proposal = await deps.store.proposals.approve(id);
    return print(`approved ${proposal.id} (${proposal.type})${proposal.appliedEntryId ? `; applied ${proposal.appliedEntryId}` : ''}`);
  },

  reject: async (parsed) => {
    const id = parsed.positional[0];
    if (!id) return print('usage: /memory reject <proposalId> [reason...]');
    const reason = parsed.positional.slice(1).join(' ').trim() || undefined;
    const proposal = await deps.store.proposals.reject(id, reason);
    return print(`rejected ${proposal.id}${proposal.decisionReason ? `: ${proposal.decisionReason}` : ''}`);
  },

  usage: async () => print(USAGE),
  help: async () => print(USAGE),
});
