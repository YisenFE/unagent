import { deepStrictEqual, ok, strictEqual } from 'node:assert/strict';
import type { ModelEvent, PluginEntry } from '@unagent/contracts';
import { createKernel } from '@unagent/kernel';
import { FakeModel, blockingTool, callTool, echoTool, fail, hang, say, testProfile } from '@unagent/testkit';
import { assertLogConsistent, outcomes, toolResults, until, withRig, type ConformanceCase } from './support.ts';

/** A loop must return promptly after an interrupt, well inside the kernel's grace period. */
const PROMPT_MS = 1_000;

const twoCalls: { events: ModelEvent[] } = {
  events: [
    { type: 'tool.call', id: 'c1', name: 'echo', args: { text: 'a' } },
    { type: 'tool.call', id: 'c2', name: 'echo', args: { text: 'b' } },
    { type: 'finish', reason: 'tool_use' },
  ],
};

/**
 * Cases every agent-loop@1 implementation must pass. `loop` returns a fresh
 * plugin entry that provides `agentLoop`.
 */
export const agentLoopConformance = (loop: () => PluginEntry): ConformanceCase[] => {
  const options = (model: FakeModel, extra: Partial<Parameters<typeof withRig>[0]> = {}) => ({
    model, tools: [echoTool], plugins: [loop()], replaces: ['loop-default'], ...extra,
  });
  return [
    {
      name: 'completes the turn when the model answers without tool calls',
      run: () => withRig(options(new FakeModel([say('hi')])), async ({ session }) => {
        await session.submit('hello', 'test');
        await session.whenIdle();
        deepStrictEqual(outcomes(session.log.events), [{ status: 'completed' }]);
        assertLogConsistent(session.log.events);
      }),
    },
    {
      name: 'runs every tool call of a message, then sends the results to the model',
      run: async () => {
        const model = new FakeModel([twoCalls, say('done')]);
        await withRig(options(model), async ({ session }) => {
          await session.submit('go', 'test');
          await session.whenIdle();
          deepStrictEqual(toolResults(session.log.events).map((event) => event.callId), ['c1', 'c2']);
          deepStrictEqual(model.requests[1]?.messages.slice(-2).map((message) => message.role), ['tool', 'tool']);
          deepStrictEqual(outcomes(session.log.events), [{ status: 'completed' }]);
          assertLogConsistent(session.log.events);
        });
      },
    },
    {
      name: 'keeps going after a denied call so the model can choose another way',
      run: async () => {
        const model = new FakeModel([callTool('echo', { text: 'x' }, 'c1'), say('fine')]);
        const deny = async () => ({ decision: 'deny', scope: 'once', by: 'user' }) as const;
        await withRig(options(model, { approver: deny }), async ({ session }) => {
          await session.submit('go', 'test');
          await session.whenIdle();
          strictEqual(toolResults(session.log.events)[0]?.result.status, 'error');
          strictEqual(model.requests.length, 2);
          deepStrictEqual(outcomes(session.log.events), [{ status: 'completed' }]);
        });
      },
    },
    {
      name: 'ends the turn as failed when the model call fails',
      run: () => withRig(options(new FakeModel([fail('boom')])), async ({ session }) => {
        await session.submit('go', 'test');
        await session.whenIdle();
        strictEqual(outcomes(session.log.events)[0]?.status, 'failed');
        assertLogConsistent(session.log.events);
      }),
    },
    {
      name: 'returns promptly as interrupted when interrupted while the model streams',
      run: async () => {
        const model = new FakeModel([hang([{ type: 'text.delta', text: 'partial' }])]);
        await withRig(options(model), async ({ session }) => {
          const hanging = model.hanging();
          await session.submit('go', 'test');
          await hanging;
          const started = Date.now();
          session.interrupt();
          await session.whenIdle();
          ok(Date.now() - started < PROMPT_MS, `the loop took ${Date.now() - started} ms to return after an interrupt`);
          deepStrictEqual(outcomes(session.log.events), [{ status: 'interrupted', reason: 'user' }]);
          assertLogConsistent(session.log.events);
        });
      },
    },
    {
      name: 'returns promptly as interrupted when interrupted during a tool call',
      run: async () => {
        const block = blockingTool();
        await withRig(options(new FakeModel([callTool('block', {}, 'c1')]), { tools: [block] }), async ({ session }) => {
          await session.submit('go', 'test');
          await block.started;
          const started = Date.now();
          session.interrupt();
          await session.whenIdle();
          block.release();
          ok(Date.now() - started < PROMPT_MS, `the loop took ${Date.now() - started} ms to return after an interrupt`);
          deepStrictEqual(outcomes(session.log.events), [{ status: 'interrupted', reason: 'user' }]);
          assertLogConsistent(session.log.events);
        });
      },
    },
    {
      name: 'sends reasoning back on the next request of a tool loop',
      run: async () => {
        const model = new FakeModel([
          { events: [{ type: 'reasoning.delta', text: 'think' }, { type: 'tool.call', id: 'c1', name: 'echo', args: { text: 'x' } }, { type: 'finish', reason: 'tool_use' }] },
          say('done'),
        ]);
        await withRig(options(model), async ({ session }) => {
          await session.submit('go', 'test');
          await session.whenIdle();
          const assistant = model.requests[1]?.messages.find((message) => message.role === 'assistant');
          strictEqual(assistant?.role === 'assistant' ? assistant.reasoning : undefined, 'think');
        });
      },
    },
    {
      name: 'leaves a log that resumes cleanly after a crash while a tool runs',
      run: async () => {
        const block = blockingTool();
        let crashed;
        let sessionId;
        await withRig(options(new FakeModel([callTool('block', {}, 'c1')]), { tools: [block] }), async ({ session, store }) => {
          await session.submit('go', 'test');
          await block.started;
          await session.log.flush();
          crashed = store.crashedCopy('process');
          sessionId = session.id;
          block.release();
        });
        const { plugins } = testProfile({ model: new FakeModel([say('again')]), tools: [echoTool, blockingTool()], store: crashed });
        const kernel = await createKernel({ plugins: [...plugins.filter((entry) => entry.plugin.name !== 'loop-default'), loop()] });
        try {
          const { session } = await kernel.sessions.resume(sessionId as never);
          await session.submit('continue', 'test');
          await until(() => outcomes(session.log.events).length === 2, 'the next turn');
          await session.whenIdle();
          assertLogConsistent(session.log.events);
          strictEqual(outcomes(session.log.events)[1]?.status, 'completed');
        } finally {
          await kernel.dispose();
        }
      },
    },
  ];
};
