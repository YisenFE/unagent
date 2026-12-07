import type { SessionEvent } from '@unagent/contracts';
import { describe, expect, it } from 'vitest';
import { createStyle } from '../src/style.ts';
import { TeamTracker, renderTeamEvent, teamRows } from '../src/team-view.ts';

const style = createStyle(false);
let seq = 0;
const ev = (body: Record<string, unknown>): SessionEvent => ({ seq: (seq += 1), at: 1_000, sessionId: 's1', ...body }) as unknown as SessionEvent;

const events: SessionEvent[] = [
  ev({ type: 'team/task', taskId: 't1', title: 'build api', status: 'open', owner: 'impl', note: '', artifacts: [], by: 'main' }),
  ev({ type: 'team/task', taskId: 't2', title: 'review', status: 'blocked', owner: 'rev', note: '', artifacts: [], by: 'main' }),
  ev({ type: 'team/channel-opened', channel: 'design', topic: 'api shape', goal: 'agree', members: ['impl', 'rev'], by: 'main' }),
  ev({ type: 'team/message', channel: 'design', messageId: 1, from: 'impl', kind: 'message', text: 'use REST' }),
  ev({ type: 'team/message', channel: 'design', messageId: 2, from: 'rev', kind: 'decision', text: 'REST with tokens' }),
  ev({ type: 'team/message', channel: 'design', messageId: 3, from: 'impl', kind: 'escalate', text: 'which auth?' }),
];

describe('team view', () => {
  it('summarizes the board and open channels under the agent panel', () => {
    const tracker = new TeamTracker();
    for (const event of events) tracker.apply(event);
    expect(teamRows(tracker.state, style, 200)).toEqual([
      'board 1 open · 0 in progress · 1 blocked · 0 done',
      '#design open impl, rev · 3 msgs · 1 escalation(s) · last decision: REST with tokens',
    ]);
    tracker.apply(ev({ type: 'team/channel-closed', channel: 'design', by: 'main', resolution: 'done' }));
    expect(teamRows(tracker.state, style, 200)).toEqual(['board 1 open · 0 in progress · 1 blocked · 0 done']);
  });

  it('prints one transcript line per team event', () => {
    expect(events.map((event) => renderTeamEvent(event, style))).toEqual([
      '  task t1 build api · open · owner impl (by main)',
      '  task t2 review · blocked · owner rev (by main)',
      '  #design opened by main with impl, rev · api shape',
      '  #design impl: use REST',
      '  #design rev [decision]: REST with tokens',
      '  #design impl [escalate]: which auth?',
    ]);
    expect(renderTeamEvent(ev({ type: 'turn/started', turnId: 'x', inputIds: [] }), style)).toBeNull();
  });

  it('rebuilds from a snapshot', () => {
    const tracker = new TeamTracker();
    tracker.reset({
      lastSeq: 1, state: 'idle', transcript: [], pendingApprovals: [], pendingUserInputs: [], usage: { requests: 0, input: 0, output: 0, reasoning: 0, cached: 0, cacheBase: 0, lastInput: 0 },
      team: { tasks: [{ id: 't1', title: 'x', status: 'done', owner: null, note: '', artifacts: [], updatedBy: 'main' }], channels: [] },
    });
    expect(teamRows(tracker.state, style, 200)).toEqual(['board 0 open · 0 in progress · 0 blocked · 1 done']);
  });
});
