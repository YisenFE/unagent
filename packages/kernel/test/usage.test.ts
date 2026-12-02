import { cacheHitRate } from '@unagent/contracts';
import { FakeModel, eventsOfType, hang, testProfile } from '@unagent/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { createKernel, projectSnapshot, type Kernel } from '../src/index.ts';

let kernel: Kernel | undefined;
afterEach(async () => {
  await kernel?.dispose();
  kernel = undefined;
});

const usage = (input: number, output: number, cached?: number) =>
  ({ type: 'usage', input, output, ...(cached === undefined ? {} : { cached }) }) as const;

describe('token usage', () => {
  it('logs usage per request and folds totals, cache rate and context fill into the snapshot', async () => {
    const model = new FakeModel([
      { events: [{ type: 'text.delta', text: 'a' }, usage(1000, 40, 0), { type: 'finish', reason: 'stop' }] },
      { events: [{ type: 'text.delta', text: 'b' }, usage(1200, 60, 900), { type: 'finish', reason: 'stop' }] },
    ]);
    const { plugins } = testProfile({ model });
    kernel = await createKernel({ plugins });
    const session = await kernel.sessions.create({ cwd: '/w' });
    await session.submit('one', 'test');
    await session.whenIdle();
    await session.submit('two', 'test');
    await session.whenIdle();
    expect(eventsOfType(session.log.events, 'model/usage').map((event) => event.usage)).toEqual([
      { input: 1000, output: 40, cached: 0 },
      { input: 1200, output: 60, cached: 900 },
    ]);
    const totals = projectSnapshot(session.log.events, 'idle').usage;
    expect(totals).toEqual({ requests: 2, input: 2200, output: 100, reasoning: 0, cached: 900, cacheBase: 2200, lastInput: 1200 });
    expect(cacheHitRate(totals)).toBeCloseTo(900 / 2200);
  });

  it('records usage reported before an interrupt', async () => {
    const model = new FakeModel([hang([usage(500, 5)])]);
    const { plugins } = testProfile({ model });
    kernel = await createKernel({ plugins });
    const session = await kernel.sessions.create({ cwd: '/w' });
    const hanging = model.hanging();
    await session.submit('go', 'test');
    await hanging;
    session.interrupt();
    await session.whenIdle();
    expect(eventsOfType(session.log.events, 'model/usage')).toHaveLength(1);
  });

  it('reports the model and approval policy the session runs with', async () => {
    const { plugins } = testProfile({ model: new FakeModel(), approver: null });
    kernel = await createKernel({ plugins, session: { maxContextTokens: 64_000 } });
    const session = await kernel.sessions.create({ cwd: '/w' });
    expect(session.info()).toEqual({ model: 'fake', reasoning: null, approval: null, sessionApproval: null, contextLimit: 64_000, presentation: 'native' });
  });
});
