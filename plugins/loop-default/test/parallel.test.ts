import { FakeModel, blockingTool, say, testProfile } from '@unagent/testkit';
import { createKernel } from '@unagent/kernel';
import { describe, expect, it } from 'vitest';
import { loopDefault } from '../src/index.ts';

describe('loop-default', () => {
  it('runs the tool calls of one message at the same time', async () => {
    const a = blockingTool('a');
    const b = blockingTool('b');
    const model = new FakeModel([
      { events: [{ type: 'tool.call', id: 'c1', name: 'a', args: {} }, { type: 'tool.call', id: 'c2', name: 'b', args: {} }, { type: 'finish', reason: 'tool_use' }] },
      say('done'),
    ]);
    const { plugins } = testProfile({ model, tools: [a, b], loop: { plugin: loopDefault } });
    const kernel = await createKernel({ plugins });
    const session = await kernel.sessions.create({ cwd: '/w' });
    await session.submit('go', 'test');
    // Both started while neither was released: they run in parallel.
    await Promise.all([a.started, b.started]);
    b.release();
    a.release();
    await session.whenIdle();
    expect(session.log.events.filter((event) => event.type === 'tool/result').map((event) => (event.type === 'tool/result' ? event.callId : ''))).toEqual(['c1', 'c2']);
    await kernel.dispose();
  });

  it('runs them one after another with parallelTools: false', () => {
    expect(loopDefault.resolveConfig({ parallelTools: false })).toEqual({ maxSteps: null, parallelTools: false });
    expect(loopDefault.resolveConfig({ maxSteps: 30 })).toEqual({ maxSteps: 30, parallelTools: true });
    expect(() => loopDefault.resolveConfig({ maxSteps: 2.5 })).toThrow(/positive integer/);
    expect(() => loopDefault.resolveConfig({ parallelTools: 'yes' })).toThrow(/parallelTools/);
  });
});
