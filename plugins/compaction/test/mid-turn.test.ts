import { definePlugin, type ChatMessage, type ModelRequest, type SessionEvent } from '@unagent/contracts';
import { createKernel, localPrincipal, type Kernel } from '@unagent/kernel';
import { FakeModel, callTool, echoTool, say, testProfile, type FakeReply } from '@unagent/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { compaction, latestCompaction, planSalvage, projectHistory } from '../src/index.ts';
import { SUMMARY_REQUEST } from '../src/summary.ts';
import { LogBuilder } from './log-builder.ts';

let kernel: Kernel | undefined;
afterEach(async () => {
  await kernel?.dispose();
  kernel = undefined;
});

const LIMIT = 12_000;
const TASK = 'migrate every module and keep the public API';

const isSummary = (request: ModelRequest): boolean => request.messages.at(-1)?.content === SUMMARY_REQUEST;

/** Answers `steps` tool calls and then finishes; summary requests are served in between, whenever they come. */
const longTurnModel = (steps: number): FakeModel => {
  let done = 0;
  const reply = (request: ModelRequest): FakeReply => {
    if (isSummary(request)) return say('SUMMARY');
    done += 1;
    return done > steps ? say('all done') : callTool('echo', { text: `${done} `.padEnd(2_000, 'x') }, `call_${done}`);
  };
  return new FakeModel(Array.from({ length: steps * 3 }, () => reply));
};

/** Prompt text that compaction cannot remove, such as project instructions and tool schemas. */
const fixedPrompt = (tokens: number) => definePlugin({
  name: 'fixed-prompt',
  resolveConfig: () => undefined,
  apply: (ctx) => ctx.section(async () => 'y'.repeat(tokens * 4)),
});

const start = async (model: FakeModel, fixedTokens = 0): Promise<Kernel> => {
  const plugins = testProfile({ model, tools: [echoTool] }).plugins.filter((entry) => entry.plugin.name !== 'context-default');
  kernel = await createKernel({ plugins: [...plugins, { plugin: compaction }, { plugin: fixedPrompt(fixedTokens) }], session: { maxContextTokens: LIMIT } });
  return kernel;
};

const compactions = (events: readonly SessionEvent[]): number =>
  events.filter((event) => event.type === 'plugin/event' && event.plugin === 'compaction').length;

/** Every tool result must follow the assistant message that issued its call. */
const orphanResults = (messages: readonly ChatMessage[]): string[] => {
  const issued = new Set<string>();
  const orphans: string[] = [];
  for (const message of messages) {
    if (message.role === 'assistant') for (const call of message.toolCalls) issued.add(call.id);
    if (message.role === 'tool' && !issued.has(message.callId)) orphans.push(message.callId);
  }
  return orphans;
};

describe('compaction inside a running turn', () => {
  it('compacts one long turn as often as needed and lets it finish', async () => {
    const model = longTurnModel(40);
    const session = await (await start(model)).sessions.create({ cwd: '/w' });
    await session.submit(TASK, 'test');
    await session.whenIdle();

    const events = session.log.events;
    expect(events.filter((event) => event.type === 'turn/completed').at(-1)).toMatchObject({ outcome: { status: 'completed' } });
    const count = compactions(events);
    expect(count).toBeGreaterThan(1);
    // Far fewer than the 40 steps: compaction must not run again on every step.
    expect(count).toBeLessThan(10);

    const working = model.requests.filter((request) => !isSummary(request));
    for (const request of working) expect(orphanResults(request.messages)).toEqual([]);
    const last = working.at(-1)?.messages ?? [];
    expect(last[0]?.content).toContain('SUMMARY');
    expect(last[1]).toEqual({ role: 'user', content: TASK });
    // Replaying the log gives the history the model saw.
    expect(projectHistory(events).slice(0, last.length)).toEqual(last);
  });

  it('keeps compacting when the fixed part of the prompt fills half the window', async () => {
    const model = longTurnModel(40);
    const session = await (await start(model, LIMIT / 2)).sessions.create({ cwd: '/w' });
    await session.submit(TASK, 'test');
    await session.whenIdle();

    expect(session.log.events.filter((event) => event.type === 'turn/completed').at(-1)).toMatchObject({ outcome: { status: 'completed' } });
    const count = compactions(session.log.events);
    expect(count).toBeGreaterThan(1);
    expect(count).toBeLessThan(40);
  });

  it('does not ask for a summary on every step when compaction cannot shrink the request', async () => {
    // Above the high-water mark from the first request, with small steps on top.
    const model = new FakeModel(Array.from({ length: 60 }, (_, index) => (request: ModelRequest): FakeReply => {
      if (isSummary(request)) return say('SUMMARY');
      return index >= 20 ? say('all done') : callTool('echo', { text: 'ok' }, `call_${index}`);
    }));
    const session = await (await start(model, LIMIT * 0.88)).sessions.create({ cwd: '/w' });
    await session.submit(TASK, 'test');
    await session.whenIdle();
    const summaries = model.requests.filter(isSummary).length;
    expect(model.requests.length - summaries).toBeGreaterThan(10);
    expect(summaries).toBeLessThanOrEqual(2);
  });

  it('does not compact again on the first request after /compact', async () => {
    const usage = { type: 'usage', input: LIMIT - 100, output: 5 } as const;
    const model = new FakeModel([
      { events: [usage, { type: 'text.delta', text: 'one' }, { type: 'finish', reason: 'stop' }] },
      say('SUMMARY'),
      say('two'),
    ]);
    const session = await (await start(model)).sessions.create({ cwd: '/w' });
    await session.submit('first', 'test');
    await session.whenIdle();
    await kernel?.bus.runCommand(localPrincipal('user'), session.id, 'compact', '0');
    await session.submit('second', 'test');
    await session.whenIdle();
    expect(compactions(session.log.events)).toBe(1);
    expect(model.requests).toHaveLength(3);
  });
});

describe('planSalvage', () => {
  const options = { keepRecentTurns: 2, maxSourceChars: 400_000, maxToolResultChars: 12_000 };

  it('keeps the turn-based plan when it frees enough room', () => {
    const log = new LogBuilder();
    const first = log.turn(1, 'a'.repeat(4_000));
    log.turn(2);
    log.turn(3);
    expect(planSalvage(log.events, null, { ...options, targetTokens: 500 })).toMatchObject({ throughSeq: first, keepRecentTurns: 2 });
  });

  it('can cut after a failed turn, so a session that hit the limit is recoverable', () => {
    const log = new LogBuilder();
    log.input(1);
    log.start(1);
    log.answer(1, 'a'.repeat(4_000));
    const end = log.add('turn/completed', { turnId: 't1', outcome: { status: 'failed', error: 'above the limit' } });
    log.input(2);
    log.start(2);
    expect(planSalvage(log.events, null, { ...options, targetTokens: 500 })?.throughSeq).toBe(end);
  });

  it('never trims the previous summary from the source', () => {
    const log = new LogBuilder();
    log.compaction('EARLIER', log.turn(1));
    for (let n = 2; n < 6; n += 1) log.turn(n, 'b'.repeat(3_000));
    const plan = planSalvage(log.events, latestCompaction(log.events), { ...options, keepRecentTurns: 0, maxSourceChars: 4_000, targetTokens: 500 });
    expect(plan?.omittedGroups).toBeGreaterThan(0);
    expect(plan?.sourceMessages[0]?.content).toContain('EARLIER');
  });
});
