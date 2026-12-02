import { asRequestId, type SessionEvent, type SessionInfo } from '@unagent/contracts';
import { describe, expect, it } from 'vitest';
import { StatusTracker, createStyle, emptyStatus, formatTokens, statusRows } from '../src/index.ts';

const plain = createStyle(false);
const color = createStyle(true);
const extra = { sessionId: 'abcdef123456', cwd: '/w' };
const at = { seq: 1, at: 0, sessionId: 's' } as const;
const event = (body: object): SessionEvent => ({ ...at, ...body }) as unknown as SessionEvent;
const info = (overrides: Partial<SessionInfo> = {}): SessionInfo => ({
  model: 'deepseek-flash', reasoning: 'high', approval: { mode: 'read-only', allowTools: [], denyTools: [] }, contextLimit: 200_000, ...overrides,
});
const usage = (input: number, output: number, extras: object = {}) => event({ type: 'model/usage', turnId: 't', step: 0, usage: { input, output, ...extras } });

describe('status rows', () => {
  it('formats token counts compactly', () => {
    expect([950, 1_000, 1_234, 12_345, 200_000, 1_250_000].map(formatTokens)).toEqual(['950', '1k', '1.23k', '12.3k', '200k', '1.25M']);
  });

  it('puts model/thinking/context first, usage second and session/approval third', () => {
    const tracker = new StatusTracker();
    tracker.attached(info({ approval: { mode: 'allow-all', allowTools: [], denyTools: ['shell'] } }));
    tracker.apply(usage(10_000, 500, { cached: 0 }));
    tracker.apply(usage(30_000, 700, { cached: 20_000, reasoning: 300 }));
    expect(statusRows(tracker.state, extra, plain, 200)).toEqual([
      'deepseek-flash · thinking high · context 15% 30k/200k',
      'tokens 40k in / 1.2k out · cache 50% · reasoning 300 · 2 req',
      'session abcdef12 · approval allow-all -shell · /w · Enter send · Shift+Enter newline · Ctrl-D quit',
    ]);
  });

  it('follows a /model switch: the name and the context denominator change together', () => {
    const tracker = new StatusTracker();
    tracker.attached(info({ contextLimit: 1_000_000 }));
    tracker.apply(usage(500_000, 1_000));
    tracker.apply(event({ type: 'model/changed', model: 'deepseek-v4-pro', provider: 'big', contextWindow: 128_000, by: 'user' }));
    expect(statusRows(tracker.state, extra, plain, 200)[0]).toBe('deepseek-v4-pro · thinking high · context 391% 500k/128k');
    expect(tracker.state.info?.contextLimit).toBe(128_000);
    // A model/effort change carries the new thinking label with it.
    tracker.apply(event({ type: 'model/changed', model: 'deepseek-v4-pro', provider: 'big', contextWindow: 128_000, reasoning: 'max', by: 'user' }));
    expect(statusRows(tracker.state, extra, plain, 200)[0]).toBe('deepseek-v4-pro · thinking max · context 391% 500k/128k');
  });

  it('shows zero tokens instead of "none yet" before the first request, and "connecting" only while detached', () => {
    expect(statusRows(emptyStatus(), extra, plain, 200)[0]).toBe('connecting to daemon…');
    const tracker = new StatusTracker();
    tracker.attached(info());
    expect(statusRows(tracker.state, extra, plain, 200).slice(0, 2)).toEqual([
      'deepseek-flash · thinking high · context 0% 0/200k',
      'tokens 0 in · 0 out',
    ]);
    tracker.disconnected();
    expect(statusRows(tracker.state, extra, plain, 200)[0]).toBe('connecting to daemon…');
  });

  it('tells the user to restart a daemon that sends no session info', () => {
    const tracker = new StatusTracker();
    tracker.attached(undefined);
    const rows = statusRows(tracker.state, extra, plain, 200);
    expect(rows[0]).toContain('restart it');
    expect(rows).toHaveLength(2);
  });

  it('colors context fill and cache rate by threshold', () => {
    const fill = (input: number): string => {
      const tracker = new StatusTracker();
      tracker.attached(info({ contextLimit: 1_000 }));
      tracker.apply(usage(input, 1, { cached: input }));
      return statusRows(tracker.state, extra, color, 400)[0] ?? '';
    };
    expect(fill(300)).toContain('\u001b[32m30%');
    expect(fill(600)).toContain('\u001b[33m60%');
    expect(fill(900)).toContain('\u001b[31m90%');
    const tracker = new StatusTracker();
    tracker.attached(info());
    tracker.apply(usage(1_000, 1, { cached: 100 }));
    expect(statusRows(tracker.state, extra, color, 400)[1]).toContain('\u001b[31m10%');
  });

  it('lists session-wide allows, shows "default" thinking and warns when no approver is configured', () => {
    const tracker = new StatusTracker();
    tracker.attached(info({ reasoning: null }));
    tracker.apply(event({ type: 'approval/requested', requestId: asRequestId('r1'), callId: 'c', name: 'shell', args: {}, risk: 'high', expiresAt: 0 }));
    tracker.apply(event({ type: 'approval/resolved', requestId: asRequestId('r1'), callId: 'c', decision: 'allow', scope: 'session', by: 'u' }));
    const rows = statusRows(tracker.state, extra, plain, 200);
    expect(rows[0]).toContain('thinking default');
    expect(rows[2]).toContain('approval read-only session +shell');
    tracker.attached(info({ approval: null }));
    expect(statusRows(tracker.state, extra, plain, 200)[2]).toContain('approval none (all tools denied)');
  });

  it('never lets a truncated colored row bleed color', () => {
    const tracker = new StatusTracker();
    tracker.attached(info());
    const row = statusRows(tracker.state, extra, color, 20)[2] ?? '';
    expect(row.endsWith('\u001b[0m…')).toBe(true);
  });
});
