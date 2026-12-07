import { deepStrictEqual } from 'node:assert/strict';
import { describe, expect, it } from 'vitest';
import { parseTuiArgs, stripSeparator } from '../src/args.ts';

const base = {
  command: 'new' as const,
  session: undefined,
  pickSession: false,
  plain: false,
  noDaemon: false,
  ui: 'legacy' as const,
  help: false,
  socket: undefined,
  cwd: undefined,
};

describe('the TUI arguments', () => {
  it('reads the pnpm spelling, which needs no separator', () => {
    deepStrictEqual(parseTuiArgs(['--session', 'abc', '--plain']), {
      ...base,
      command: 'resume',
      session: 'abc',
      plain: true,
    });
  });

  it('reads the npm spelling, where the separator survives into argv', () => {
    deepStrictEqual(parseTuiArgs(['--', '--session', 'abc', '--plain']), {
      ...base,
      command: 'resume',
      session: 'abc',
      plain: true,
    });
  });

  it('defaults to a new interactive session on the default socket', () => {
    deepStrictEqual(parseTuiArgs([]), base);
  });

  it('maps `unagent resume <id>` onto an explicit resume', () => {
    deepStrictEqual(parseTuiArgs(['resume', 'sess-123']), {
      ...base,
      command: 'resume',
      session: 'sess-123',
    });
  });

  it('marks a picker resume when `unagent resume` has no id', () => {
    deepStrictEqual(parseTuiArgs(['resume']), { ...base, command: 'resume', pickSession: true });
  });

  it('keeps flags after the resume positional', () => {
    deepStrictEqual(parseTuiArgs(['resume', 's1', '--plain', '--no-daemon']), {
      ...base,
      command: 'resume',
      session: 's1',
      pickSession: false,
      plain: true,
      noDaemon: true,
    });
  });

  it('still accepts --session alongside resume', () => {
    expect(parseTuiArgs(['resume', '--session', 'abc']).session).toBe('abc');
    expect(parseTuiArgs(['resume', '--session', 'abc']).pickSession).toBe(false);
  });

  it('maps --no-daemon onto noDaemon', () => {
    expect(parseTuiArgs(['--no-daemon']).noDaemon).toBe(true);
  });

  it('selects the parallel Ratatui UI with --ui ratatui', () => {
    expect(parseTuiArgs(['--ui', 'ratatui']).ui).toBe('ratatui');
  });

  it('refuses an unknown UI renderer', () => {
    expect(() => parseTuiArgs(['--ui', 'ink'])).toThrow(/unknown --ui/);
  });

  it('drops only a leading separator, so a later -- keeps its meaning', () => {
    deepStrictEqual(stripSeparator(['--', '--session', 'abc']), ['--session', 'abc']);
    deepStrictEqual(stripSeparator(['--session', '--', 'abc']), ['--session', '--', 'abc']);
    deepStrictEqual(stripSeparator([]), []);
  });

  it('still refuses an option it does not know', () => {
    expect(() => parseTuiArgs(['--nope'])).toThrow();
  });

  it('refuses an unknown subcommand and extra resume ids', () => {
    expect(() => parseTuiArgs(['frobnicate'])).toThrow(/unknown command/);
    expect(() => parseTuiArgs(['resume', 'a', 'b'])).toThrow(/usage/);
  });

  it('parses --help and -h', () => {
    expect(parseTuiArgs(['--help']).help).toBe(true);
    expect(parseTuiArgs(['-h']).help).toBe(true);
  });
});
