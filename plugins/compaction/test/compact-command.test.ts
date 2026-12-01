import { compaction, COMPACTION_EVENT } from '../src/index.ts';
import { validatorAjv } from '@unagent/plugin-validator-ajv';
import { FakeModel, say, testProfile } from '@unagent/testkit';
import { createKernel, localPrincipal, type Kernel } from '@unagent/kernel';
import { afterEach, describe, expect, it } from 'vitest';

let kernel: Kernel | undefined;
afterEach(async () => {
  await kernel?.dispose();
  kernel = undefined;
});

/** testProfile minus context-default (replaced by compaction) and its accepting validator (replaced by Ajv). */
const compactProfile = (model: FakeModel) => {
  const { plugins, store } = testProfile({ model });
  return {
    store,
    plugins: [
      ...plugins.filter((entry) => entry.plugin.name !== 'context-default' && entry.plugin.name !== 'test-validator'),
      { plugin: validatorAjv },
      { plugin: compaction },
    ],
  };
};

const principal = localPrincipal('t');

describe('/compact command', () => {
  it('writes a validated compaction event and the next request carries the summary', async () => {
    const model = new FakeModel([say('a1'), say('a2'), say('a3'), say('## 目标\ncheckpoint summary'), say('a4')]);
    kernel = await createKernel({ plugins: compactProfile(model).plugins });
    const session = await kernel.sessions.create({ cwd: '/w' });

    for (const text of ['q1', 'q2', 'q3']) {
      await session.submit(text, 'test');
      await session.whenIdle();
    }

    const result = await kernel.bus.runCommand(principal, session.id, 'compact', '1');
    expect(result.actions[0]).toMatchObject({ type: 'print', text: expect.stringContaining('compacted through event #') });

    const event = session.log.events.find((e) => e.type === 'plugin/event' && e.name === COMPACTION_EVENT);
    expect(event).toMatchObject({ type: 'plugin/event', plugin: 'compaction', modelVisible: true, ignorable: true });
    const payload = event?.type === 'plugin/event' ? event.payload as Record<string, unknown> : {};
    expect(payload).toMatchObject({ version: 1, keepRecentTurns: 1, summary: '## 目标\ncheckpoint summary', model: 'fake' });
    expect(payload.throughSeq).toEqual(expect.any(Number));

    await session.submit('q4', 'test');
    await session.whenIdle();

    // The summarizer call is request index 3; the turn after /compact is index 4.
    const nextRequest = model.requests[4];
    expect(nextRequest?.messages[0]).toMatchObject({ role: 'user', content: expect.stringContaining('checkpoint summary') });
    // The kept tail (turn 3) is still present verbatim.
    expect(nextRequest?.messages.some((m) => m.role === 'user' && m.content === 'q3')).toBe(true);
    // Compacted-away turns no longer project verbatim after the summary.
    expect(nextRequest?.messages.some((m) => m.role === 'user' && m.content === 'q1')).toBe(false);
  });

  it('reports nothing to compact and rejects bad arguments without writing an event', async () => {
    const model = new FakeModel([say('a1')]);
    kernel = await createKernel({ plugins: compactProfile(model).plugins });
    const session = await kernel.sessions.create({ cwd: '/w' });
    await session.submit('q1', 'test');
    await session.whenIdle();

    const none = await kernel.bus.runCommand(principal, session.id, 'compact', '');
    expect(none.actions[0]).toMatchObject({ type: 'print', text: expect.stringContaining('nothing to compact') });

    const bad = await kernel.bus.runCommand(principal, session.id, 'compact', 'abc');
    expect(bad.actions[0]).toMatchObject({ type: 'print', text: expect.stringContaining('usage: /compact') });

    expect(session.log.events.some((e) => e.type === 'plugin/event')).toBe(false);
  });

  it('is listed among session commands', async () => {
    const model = new FakeModel();
    kernel = await createKernel({ plugins: compactProfile(model).plugins });
    const session = await kernel.sessions.create({ cwd: '/w' });
    expect(kernel.bus.listCommands(principal, session.id).map((c) => c.name)).toContain('compact');
  });
});
