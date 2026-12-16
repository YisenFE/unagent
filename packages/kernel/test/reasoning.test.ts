import { FakeModel, echoTool, eventsOfType, hang, say, testProfile } from '@unagent/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { deriveMessages } from '@unagent/plugin-context-default';
import { createKernel, type Kernel } from '../src/index.ts';

let kernel: Kernel | undefined;
afterEach(async () => {
  await kernel?.dispose();
  kernel = undefined;
});

const think = (text: string) => ({ type: 'reasoning.delta', text }) as const;

describe('reasoning (thinking mode)', () => {
  it('logs reasoning with the message and sends it back on the next request of a tool loop', async () => {
    const model = new FakeModel([
      { events: [think('Need '), think('to echo.'), { type: 'tool.call', id: 'c1', name: 'echo', args: { text: 'x' } }, { type: 'finish', reason: 'tool_use' }] },
      say('done'),
    ]);
    const { plugins } = testProfile({ model, tools: [echoTool] });
    kernel = await createKernel({ plugins });
    const session = await kernel.sessions.create({ cwd: '/w' });
    const streamed: string[] = [];
    session.subscribe((update) => update.kind === 'reasoning' && streamed.push(update.text));
    await session.submit('go', 'test');
    await session.whenIdle();
    expect(streamed).toEqual(['Need ', 'to echo.']);
    expect(eventsOfType(session.log.events, 'model/message')[0]?.message).toEqual({
      text: '', reasoning: 'Need to echo.', toolCalls: [{ id: 'c1', name: 'echo', args: { text: 'x' } }], finishReason: 'tool_use',
    });
    expect(model.requests[1]?.messages[1]).toEqual({
      role: 'assistant', content: '', reasoning: 'Need to echo.', toolCalls: [{ id: 'c1', name: 'echo', args: { text: 'x' } }],
    });
    expect(eventsOfType(session.log.events, 'model/message')[1]?.message).not.toHaveProperty('reasoning');
  });

  it('keeps reasoning streamed before an interrupt', async () => {
    const model = new FakeModel([hang([think('half a thought')])]);
    const { plugins } = testProfile({ model });
    kernel = await createKernel({ plugins });
    const session = await kernel.sessions.create({ cwd: '/w' });
    const hanging = model.hanging();
    await session.submit('go', 'test');
    await hanging;
    session.interrupt();
    await session.whenIdle();
    expect(eventsOfType(session.log.events, 'model/message')[0]).toMatchObject({ partial: true, message: { text: '', reasoning: 'half a thought' } });
    expect(deriveMessages(session.log.events).at(-1)).toEqual({ role: 'assistant', content: '', reasoning: 'half a thought', toolCalls: [] });
  });
});
