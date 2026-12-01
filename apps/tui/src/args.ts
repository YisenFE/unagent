import { parseArgs } from 'node:util';

/** What the TUI entry accepts; `main.ts` turns these into a TuiApp. */
export interface TuiArgs {
  socket?: string;
  session?: string;
  cwd?: string;
  plain: boolean;
  noDaemon: boolean;
}

const OPTIONS = {
  socket: { type: 'string' },
  session: { type: 'string' },
  cwd: { type: 'string' },
  plain: { type: 'boolean' },
  'no-daemon': { type: 'boolean' },
} as const;

/**
 * `pnpm tui --session x` forwards arguments verbatim, so no separator is needed. `npm run tui --
 * --session x` — and the habit of typing it — leaves the `--` in argv, where `parseArgs` ends
 * option parsing and then rejects `--session` as an unexpected positional. Drop one leading
 * separator so both spellings mean the same thing; a `--` anywhere else keeps its usual meaning.
 */
export const stripSeparator = (argv: readonly string[]): string[] =>
  argv[0] === '--' ? argv.slice(1) : [...argv];

export const parseTuiArgs = (argv: readonly string[]): TuiArgs => {
  const { values } = parseArgs({ args: stripSeparator(argv), options: OPTIONS, strict: true });
  return {
    socket: values.socket,
    session: values.session,
    cwd: values.cwd,
    plain: values.plain === true,
    noDaemon: values['no-daemon'] === true,
  };
};
