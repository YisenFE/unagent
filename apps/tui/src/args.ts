import { parseArgs } from 'node:util';

/** What the TUI entry accepts; `main.ts` turns these into a TuiApp. */
export interface TuiArgs {
  /** `new` starts a fresh session; `resume` restores one (or asks which). */
  command: 'new' | 'resume';
  /** Explicit session id, from `resume <id>` or the legacy `--session <id>`. */
  session?: string;
  /** `unagent resume` with no id: open the interactive session list. */
  pickSession: boolean;
  socket?: string;
  cwd?: string;
  plain: boolean;
  noDaemon: boolean;
  /** Interactive renderer: the shipped TypeScript TUI or the parallel Ratatui client. */
  ui: 'legacy' | 'ratatui';
  help: boolean;
}

const OPTIONS = {
  socket: { type: 'string' },
  session: { type: 'string' },
  cwd: { type: 'string' },
  plain: { type: 'boolean' },
  'no-daemon': { type: 'boolean' },
  ui: { type: 'string' },
  help: { type: 'boolean', short: 'h' },
} as const;

export const CLI_USAGE = `unagent — an agentic terminal coding assistant

Usage:
  unagent [options]                 start a new session
  unagent resume [session-id]        resume a session, or pick one from a list

Options:
      --session <id>   resume a specific session id
      --cwd <path>     working directory for a new session
      --plain          line-oriented output (pipes/tests, no raw TUI)
      --ui <name>      interactive UI: legacy (default) or ratatui
      --no-daemon      do not auto-start the background daemon
      --socket <path>  use a non-default daemon socket
  -h, --help           show this help`;

/**
 * `pnpm tui --session x` forwards arguments verbatim, so no separator is needed. `npm run tui --
 * --session x` — and the habit of typing it — leaves the `--` in argv, where `parseArgs` ends
 * option parsing and then rejects `--session` as an unexpected positional. Drop one leading
 * separator so both spellings mean the same thing; a `--` anywhere else keeps its usual meaning.
 */
export const stripSeparator = (argv: readonly string[]): string[] =>
  argv[0] === '--' ? argv.slice(1) : [...argv];

/** Parses `unagent`, `unagent resume [id]` and the legacy `--session <id>` spelling. */
export const parseTuiArgs = (argv: readonly string[]): TuiArgs => {
  const parsed = parseArgs({ args: stripSeparator(argv), options: OPTIONS, strict: true, allowPositionals: true });
  const values = parsed.values;
  const positionals = parsed.positionals;
  const first = positionals[0];

  if (first !== undefined && first !== 'resume') {
    throw new Error(`unknown command "${first}"; expected "unagent resume [session-id]" or just "unagent"`);
  }
  if (first === 'resume' && positionals.length > 2) {
    throw new Error('usage: unagent resume [session-id]');
  }

  const positionalSession = first === 'resume' ? positionals[1] : undefined;
  const session = positionalSession ?? values.session;
  const ui = values.ui ?? 'legacy';
  if (ui !== 'legacy' && ui !== 'ratatui') {
    throw new Error(`unknown --ui "${ui}"; expected "legacy" or "ratatui"`);
  }
  return {
    command: first === 'resume' || session !== undefined ? 'resume' : 'new',
    session,
    pickSession: first === 'resume' && session === undefined,
    socket: values.socket,
    cwd: values.cwd,
    plain: values.plain === true,
    noDaemon: values['no-daemon'] === true,
    ui,
    help: values.help === true,
  };
};
