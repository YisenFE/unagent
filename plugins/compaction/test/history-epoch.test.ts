import { definePlugin, type ModelRequest } from '@unagent/contracts';
import { createKernel, type Kernel } from '@unagent/kernel';
import { FakeModel, callTool, echoTool, say, testProfile, type FakeReply } from '@unagent/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { compaction } from '../src/index.ts';
import { SUMMARY_REQUEST } from '../src/summary.ts';

let kernel: Kernel | undefined;
afterEach(async () => {
  await kernel?.dispose();
  kernel = undefined;
});

const isSummary = (request: ModelRequest): boolean => request.messages.at(-1)?.content === SUMMARY_REQUEST;

describe('history epoch of prompt sections', () => {
  it('changes on the very next request after a compaction, and only then', async () => {
    let done = 0;
    const reply = (request: ModelRequest): FakeReply => {
      if (isSummary(request)) return say('SUMMARY');
      done += 1;
      return done > 20 ? say('all done') : callTool('echo', { text: `${done} `.padEnd(2_000, 'x') }, `call_${done}`);
    };
    const model = new FakeModel(Array.from({ length: 60 }, () => reply));
    const epoch = definePlugin({
      name: 'epoch-section',
      resolveConfig: () => undefined,
      apply: (ctx) => ctx.section(async (input) => `epoch=${input.session?.historyEpoch}`),
    });
    const plugins = testProfile({ model, tools: [echoTool] }).plugins.filter((entry) => entry.plugin.name !== 'context-default');
    kernel = await createKernel({ plugins: [...plugins, { plugin: compaction }, { plugin: epoch }], session: { maxContextTokens: 12_000 } });
    const session = await kernel.sessions.create({ cwd: '/w' });
    await session.submit('migrate every module', 'test');
    await session.whenIdle();

    const applied = session.log.events.filter((event) => event.type === 'plugin/event' && event.plugin === 'compaction').map((event) => event.seq);
    expect(applied.length).toBeGreaterThan(0);
    let summaries = 0;
    for (const request of model.requests) {
      if (isSummary(request)) summaries += 1;
      else expect(request.system).toContain(`epoch=${[0, ...applied][summaries]}`);
    }
  });
});
