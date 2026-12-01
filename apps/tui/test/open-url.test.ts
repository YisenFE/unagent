import { deepStrictEqual } from 'node:assert/strict';
import { describe, expect, it } from 'vitest';
import { performAction, type CommandRunner } from '../src/commands.ts';

const makeRunner = (overrides: Partial<CommandRunner> = {}) => {
  const printed: string[] = [];
  const opened: string[] = [];
  const runner: CommandRunner = {
    commands: () => [],
    run: async () => ({ actions: [] }),
    print: (line) => printed.push(line),
    exit: () => undefined,
    echo: (typed) => typed,
    error: (message) => message,
    sanitize: (text) => text,
    menu: () => undefined,
    refreshCommands: async () => undefined,
    ...overrides,
  };
  return { runner, printed, opened };
};

describe('the open-url action', () => {
  it('opens the url when the client can', () => {
    const state = makeRunner({ openUrl: (url) => state.opened.push(url) });
    performAction(state.runner, { type: 'open-url', url: 'https://example.test/login' });
    deepStrictEqual(state.opened, ['https://example.test/login']);
    deepStrictEqual(state.printed, []);
  });

  it('prints the url when the client cannot open one', () => {
    const state = makeRunner();
    performAction(state.runner, { type: 'open-url', url: 'https://example.test/login' });
    deepStrictEqual(state.printed, ['https://example.test/login']);
  });

  it('skips an action from a newer plugin instead of failing', () => {
    const state = makeRunner();
    performAction(state.runner, { type: 'something-new' });
    deepStrictEqual(state.printed, []);
    deepStrictEqual(state.opened, []);
  });

  it('ignores a url that is not a string', () => {
    const state = makeRunner();
    performAction(state.runner, { type: 'open-url', url: 42 } as unknown as { type: string });
    deepStrictEqual(state.printed, []);
  });

  it('sanitizes the url it falls back to printing', () => {
    const state = makeRunner({ sanitize: (text) => text.replace('\u001b', '') });
    performAction(state.runner, { type: 'open-url', url: 'https://example.test/\u001b[31m' });
    expect(state.printed[0]?.includes('\u001b')).toBe(false);
  });
});
