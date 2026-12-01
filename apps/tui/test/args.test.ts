import { deepStrictEqual } from 'node:assert/strict';
import { describe, expect, it } from 'vitest';
import { parseTuiArgs, stripSeparator } from '../src/args.ts';

describe('the TUI arguments', () => {
  it('reads the pnpm spelling, which needs no separator', () => {
    deepStrictEqual(parseTuiArgs(['--session', 'abc', '--plain']), {
      session: 'abc',
      plain: true,
      noDaemon: false,
      socket: undefined,
      cwd: undefined,
    });
  });

  it('reads the npm spelling, where the separator survives into argv', () => {
    deepStrictEqual(parseTuiArgs(['--', '--session', 'abc', '--plain']), {
      session: 'abc',
      plain: true,
      noDaemon: false,
      socket: undefined,
      cwd: undefined,
    });
  });

  it('defaults to a new interactive session on the default socket', () => {
    deepStrictEqual(parseTuiArgs([]), {
      session: undefined,
      plain: false,
      noDaemon: false,
      socket: undefined,
      cwd: undefined,
    });
  });

  it('maps --no-daemon onto noDaemon', () => {
    expect(parseTuiArgs(['--no-daemon']).noDaemon).toBe(true);
  });

  it('drops only a leading separator, so a later -- keeps its meaning', () => {
    deepStrictEqual(stripSeparator(['--', '--session', 'abc']), ['--session', 'abc']);
    deepStrictEqual(stripSeparator(['--session', '--', 'abc']), ['--session', '--', 'abc']);
    deepStrictEqual(stripSeparator([]), []);
  });

  it('still refuses an option it does not know', () => {
    expect(() => parseTuiArgs(['--nope'])).toThrow();
  });
});
