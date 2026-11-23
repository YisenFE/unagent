import { definePlugin, type PluginEntry, type StageHandler } from '@unagent/contracts';
import { FakeModel, callTool, echoTool, eventsOfType, say, testProfile, type ApprovalScript } from '@unagent/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { createKernel, type Kernel } from '../src/index.ts';

let kernel: Kernel | undefined;
afterEach(async () => {
  await kernel?.dispose();
  kernel = undefined;
});

const stagePlugin = (hooks: {
  before?: StageHandler<'tool/before-approval'>;
  after?: StageHandler<'tool/after-execute'>;
}): PluginEntry => ({
  plugin: definePlugin({
    name: 'test-stages',
    resolveConfig: () => undefined,
    apply(ctx) {
      if (hooks.before !== undefined) ctx.stage('tool/before-approval', hooks.before);
      if (hooks.after !== undefined) ctx.stage('tool/after-execute', hooks.after);
    },
  }),
});

const run = async (hooks: Parameters<typeof stagePlugin>[0], approver?: ApprovalScript, args: object = { text: 'x' }) => {
  const model = new FakeModel([callTool('echo', args as never, 'c1'), say('done')]);
  const { plugins } = testProfile({ model, tools: [echoTool], approver });
  kernel = await createKernel({ plugins: [...plugins, stagePlugin(hooks)] });
  const session = await kernel.sessions.create({ cwd: '/w' });
  await session.submit('go', 'test');
  await session.whenIdle();
  return { session, result: eventsOfType(session.log.events, 'tool/result')[0]?.result };
};

describe('tool pipeline stage hooks', () => {
  it('lets a before-approval gate deny a call before the approver is asked', async () => {
    let asked = 0;
    const { session, result } = await run({ before: async (input) => (input.tool === 'echo' ? { deny: 'echo is disabled here' } : undefined) }, async () => {
      asked += 1;
      return { decision: 'allow', scope: 'once', by: 'test' };
    });
    expect(result).toEqual({ status: 'error', code: 'denied', message: 'blocked: echo is disabled here; the call was not executed' });
    expect(asked).toBe(0);
    expect(eventsOfType(session.log.events, 'approval/requested')).toEqual([]);
    expect(eventsOfType(session.log.events, 'tool/started')).toEqual([]);
  });

  it('lets a gate raise the risk, so the approver sees a read-only call as high risk', async () => {
    const risks: string[] = [];
    const { session } = await run({ before: async () => ({ risk: 'high' }) }, async (request) => {
      risks.push(request.risk);
      return { decision: 'allow', scope: 'once', by: 'test' };
    });
    expect(risks).toEqual(['high']);
    expect(eventsOfType(session.log.events, 'approval/requested')[0]).toMatchObject({ risk: 'high' });
  });

  it('ignores gate answers that would allow a call or skip approval', async () => {
    let asked = 0;
    const { result } = await run({ before: async () => ({ allow: true, risk: 'low' }) as never }, async () => {
      asked += 1;
      return { decision: 'deny', scope: 'once', by: 'user' };
    });
    expect(asked).toBe(1);
    expect(result).toMatchObject({ code: 'denied', message: expect.stringContaining('denied by user') });
  });

  it('denies the call when a gate throws (fail closed)', async () => {
    const { result } = await run({ before: async () => Promise.reject(new Error('policy store offline')) });
    expect(result).toMatchObject({ code: 'denied', message: expect.stringContaining('an approval gate failed (policy store offline)') });
  });

  it('lets an after-execute hook rewrite the result, once, before it is logged', async () => {
    const { session, result } = await run(
      { after: async (input) => (input.result.status === 'ok' ? { status: 'ok', output: JSON.stringify(input.result.output).replace('sk-123', '[redacted]') } : input.result) },
      undefined,
      { text: 'key sk-123' },
    );
    expect(result).toEqual({ status: 'ok', output: '{"text":"key [redacted]"}' });
    expect(eventsOfType(session.log.events, 'tool/result')).toHaveLength(1);
    expect(JSON.stringify(eventsOfType(session.log.events, 'tool/result'))).not.toContain('sk-123');
  });

  it('withholds the output when an after-execute hook fails or returns garbage', async () => {
    const failed = await run({ after: async () => Promise.reject(new Error('redactor crashed')) }, undefined, { text: 'secret' });
    expect(failed.result).toMatchObject({ status: 'error', code: 'failed', message: expect.stringContaining('the output was withheld') });
    expect(JSON.stringify(failed.session.log.events.filter((event) => event.type === 'tool/result'))).not.toContain('secret');
    await kernel?.dispose();
    const garbage = await run({ after: async () => 'oops' as never }, undefined, { text: 'secret' });
    expect(garbage.result).toMatchObject({ status: 'error', code: 'failed', message: expect.stringContaining('invalid result') });
  });
});
