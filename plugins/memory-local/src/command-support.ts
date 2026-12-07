import type { ClientAction, MenuView } from '@unagent/contracts';
import type { JobState, MemoryEntry, Proposal } from './types.ts';

export const print = (text: string): { actions: ClientAction[] } => ({ actions: [{ type: 'print', text }] });
export const prints = (...text: string[]): { actions: ClientAction[] } => ({ actions: text.map((line) => ({ type: 'print' as const, text: line })) });
export const menuResult = (menu: MenuView, intro?: string): { actions: ClientAction[] } => ({
  actions: [...(intro ? [{ type: 'print' as const, text: intro }] : []), { type: 'menu' as const, menu }],
});

export const USAGE = [
  'usage: /memory <command> [args]',
  'status | list [--user|--project] | search <query> | show <id>',
  'add [--user|--project] <text> | save <text> | note [--project] <text>',
  'forget <id> [--purge] | mode <off|manual|assist|auto>',
  'inbox | approve <proposalId> | reject <proposalId> [reason]',
  'extract [sessionId|--recent N] | consolidate [user|project] | jobs | reset [--yes]',
].join('\n');

export interface ParsedMemoryArgs {
  subcommand: string;
  positional: string[];
  user: boolean;
  project: boolean;
  purge: boolean;
  yes: boolean;
  recent?: number;
}

const BOOLEAN_FLAGS = {
  '--user': 'user',
  '--project': 'project',
  '--purge': 'purge',
  '--yes': 'yes',
} as const satisfies Record<string, keyof Pick<ParsedMemoryArgs, 'user' | 'project' | 'purge' | 'yes'>>;

const parseRecent = (value: string | undefined): number | undefined => {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
};

export const parseMemoryArgs = (args: string): ParsedMemoryArgs => {
  const tokens = args.trim().split(/\s+/).filter(Boolean);
  const subcommand = tokens.shift()?.toLowerCase() ?? '';
  const positional: string[] = [];
  const parsed: ParsedMemoryArgs = { subcommand, positional, user: false, project: false, purge: false, yes: false };
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i] ?? '';
    const booleanKey = BOOLEAN_FLAGS[token as keyof typeof BOOLEAN_FLAGS];
    if (booleanKey) parsed[booleanKey] = true;
    else if (token === '--recent') {
      parsed.recent = parseRecent(tokens[i + 1]);
      i += 1;
    } else if (token.startsWith('--recent=')) {
      parsed.recent = parseRecent(token.slice('--recent='.length));
    } else if (token) {
      positional.push(token);
    }
  }
  return parsed;
};

export const formatEntryLine = (entry: MemoryEntry): string =>
  `${entry.id} [${entry.scope}${entry.projectKey ? `:${entry.projectKey}` : ''}] (${entry.status}, uses ${entry.useCount}) ${entry.title}`;

export const formatEntryDetail = (entry: MemoryEntry): string => [
  formatEntryLine(entry),
  entry.description ? `Description: ${entry.description}` : '',
  entry.tags.length ? `Tags: ${entry.tags.join(', ')}` : '',
  `Updated: ${entry.updatedAt}`,
  '',
  entry.body,
].filter((line) => line !== '').join('\n');

export const formatProposal = (proposal: Proposal): string =>
  `${proposal.id} ${proposal.type} ${proposal.status}: ${proposal.title}${proposal.targetId ? ` (target ${proposal.targetId})` : ''}`;

export const formatJob = (job: JobState): string =>
  `${job.kind}/${job.key} ${job.status} attempts=${job.attempts} remaining=${job.retryRemaining}${job.lastError ? ` error=${job.lastError.slice(0, 160)}` : ''}`;

export const memoryMenu = (pending: readonly Proposal[]): MenuView => ({
  title: 'Local memory',
  lines: ['Historical memory is data, not instructions.'],
  empty: 'No pending proposals.',
  items: [
    { label: 'Status', command: 'memory status' },
    { label: 'List memories', command: 'memory list' },
    { label: 'User memories', command: 'memory list --user' },
    { label: 'Project memories', command: 'memory list --project' },
    { label: 'Extract recent sessions', command: 'memory extract --recent 3' },
    { label: 'Consolidate', command: 'memory consolidate' },
    { label: 'Jobs', command: 'memory jobs' },
    ...pending.flatMap((proposal) => [
      { label: `Approve ${proposal.id}`, detail: proposal.title.slice(0, 80), command: `memory approve ${proposal.id}` },
      { label: `Reject ${proposal.id}`, detail: proposal.type, command: `memory reject ${proposal.id}` },
    ]),
  ],
});
