import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { createStyle } from '../src/style.ts';
import { pickSession, renderSessionPicker, SessionPickerState, fetchSessionSummaries } from '../src/session-picker.ts';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const sessions = [
  { id: 'a', cwd: '/w', preview: 'alpha preview', createdAt: 1, updatedAt: 1000 },
  { id: 'b', cwd: '/other', preview: 'beta text', createdAt: 1, updatedAt: 900 },
  { id: 'c', cwd: '/w', preview: 'gamma', createdAt: 1, updatedAt: 800 },
] as const;

describe('SessionPickerState', () => {
  it('filters across id, cwd and preview', () => {
    const state = new SessionPickerState(sessions as never);
    state.type('beta');
    expect(state.filtered().map((s) => s.id)).toEqual(['b']);
    state.backspace();
    state.backspace();
    state.backspace();
    state.backspace();
    expect(state.query).toBe('');
    state.type('/w');
    expect(state.filtered().map((s) => s.id).sort()).toEqual(['a', 'c']);
  });

  it('moves with wrap-around', () => {
    const state = new SessionPickerState(sessions as never);
    expect(state.choice()?.id).toBe('a');
    state.move(1);
    expect(state.choice()?.id).toBe('b');
    state.move(-1);
    expect(state.choice()?.id).toBe('a');
    state.move(-1);
    expect(state.choice()?.id).toBe('c');
  });

  it('puts sessions from the current cwd first', () => {
    const state = new SessionPickerState(sessions as never, '/w');
    expect(state.filtered().map((s) => s.id)).toEqual(['a', 'c', 'b']);
  });
});

describe('renderSessionPicker', () => {
  it('shows ids, summaries and hints', () => {
    const text = renderSessionPicker(new SessionPickerState(sessions as never), createStyle(false), 90, 2000).join('\n');
    expect(text).toContain('Resume a session');
    expect(text).toContain('alpha preview');
    expect(text).toContain('a');
    expect(text).toContain('beta text');
    expect(text).toContain('Enter resume');
  });
});

describe('pickSession driver', () => {
  it('moves down and resolves the chosen id on Enter', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const picked = pickSession({ sessions: sessions as never, input, output, color: false, columns: () => 80 });
    input.write('\u001b[B');
    input.write('\r');
    await expect(picked).resolves.toBe('b');
  });

  it('cancels with Ctrl-C', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const picked = pickSession({ sessions: sessions as never, input, output, color: false, columns: () => 80 });
    input.write('\u0003');
    await expect(picked).resolves.toBeNull();
  });
});

describe('fetchSessionSummaries against a socket', () => {
  it('rejects when nothing listens', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'unagent-picker-'));
    await expect(fetchSessionSummaries(join(dir, 'missing.sock'))).rejects.toBeTruthy();
  });
});
