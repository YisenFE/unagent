import type { JsonObject, ToolResult } from '@unagent/contracts';
import { FakeModel, callTool, echoTool, eventsOfType, say, servicePlugin, testProfile, type ApprovalScript } from '@unagent/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { createKernel, type Kernel } from '../src/index.ts';

let kernel: Kernel | undefined;
afterEach(async () => {
  await kernel?.dispose();
  kernel = undefined;
});

/** Runs one echo call and returns its tool/result plus how approval resolved. */
const runEcho = async (options: { approver?: ApprovalScript | null; noValidator?: boolean; args?: JsonObject; tool?: string; spillChars?: number }) => {
  const model = new FakeModel([callTool(options.tool ?? 'echo', options.args ?? { text: 'x' }, 'c1'), say('ok'), callTool('echo', { text: 'again' }, 'c2'), say('ok')]);
  const { plugins } = testProfile({ model, tools: [echoTool, bigTool], approver: options.approver });
  const filtered = options.noValidator === true ? plugins.filter((entry) => entry.plugin.name !== 'test-validator') : plugins;
  kernel = await createKernel({ plugins: filtered, session: { approvalTimeoutMs: 50, spillChars: options.spillChars ?? 30_000 } });
  const session = await kernel.sessions.create({ cwd: '/w' });
  await session.submit('go', 'test');
  await session.whenIdle();
  return { session, result: eventsOfType(session.log.events, 'tool/result')[0]?.result as ToolResult, resolved: eventsOfType(session.log.events, 'approval/resolved') };
};

const bigTool = { ...echoTool, name: 'big', execute: async (): Promise<ToolResult> => ({ status: 'ok', output: 'y'.repeat(100) }) };

describe('tool pipeline', () => {
  it('denies when no approver is configured (fail-closed)', async () => {
    const { result, resolved } = await runEcho({ approver: null });
    expect(result).toMatchObject({ status: 'error', code: 'denied' });
    expect(resolved[0]).toMatchObject({ decision: 'deny', by: 'kernel:no-approver' });
  });

  it('denies when the approver throws', async () => {
    const { result, resolved } = await runEcho({ approver: async () => Promise.reject(new Error('ui crashed')) });
    expect(result).toMatchObject({ code: 'denied' });
    expect(resolved[0]?.by).toBe('kernel:approver-error');
  });

  it('expires approvals that are never answered', async () => {
    const { result, resolved } = await runEcho({ approver: () => new Promise(() => undefined) });
    expect(result).toMatchObject({ code: 'denied', message: expect.stringContaining('expired') });
    expect(resolved[0]?.decision).toBe('expired');
  });

  it('refuses to run tools without a schema validator', async () => {
    const { result } = await runEcho({ noValidator: true });
    expect(result).toMatchObject({ code: 'invalid_input' });
  });

  it('returns unknown_tool for tools nobody registered', async () => {
    const { result } = await runEcho({ tool: 'nope' });
    expect(result).toMatchObject({ code: 'unknown_tool' });
  });

  it('remembers allow-for-session and skips the second approval', async () => {
    const { session, resolved } = await runEcho({ approver: async () => ({ decision: 'allow', scope: 'session', by: 'test' }) });
    await session.submit('again', 'test');
    await session.whenIdle();
    expect(resolved).toHaveLength(1);
    expect(eventsOfType(session.log.events, 'approval/requested')).toHaveLength(1);
    expect(eventsOfType(session.log.events, 'tool/result')).toHaveLength(2);
  });

  it('spills large output to a blob and keeps its start and end', async () => {
    const { result } = await runEcho({ tool: 'big', spillChars: 10 });
    expect(result).toMatchObject({ status: 'ok', output: 'yyyyy\n…[90 chars omitted]…\nyyyyy', truncated: { totalChars: 100, headChars: 5, tailChars: 5 } });
  });

  it('lets a waterfall hook wrap tool execution', async () => {
    const model = new FakeModel([callTool('echo', { text: 'x' }, 'c1'), say('ok')]);
    const { plugins } = testProfile({ model, tools: [echoTool] });
    const guard = servicePlugin('prompt', { contract: 'prompt@1', build: async () => 'sys' });
    kernel = await createKernel({ plugins: [...plugins, guard] });
    kernel.profile.addHook('waterfall:tool/execute', async () => ({ status: 'error', code: 'denied', message: 'guarded' }));
    const session = await kernel.sessions.create({ cwd: '/w' });
    await session.submit('go', 'test');
    await session.whenIdle();
    expect(eventsOfType(session.log.events, 'tool/result')[0]?.result).toMatchObject({ message: 'guarded' });
    expect(model.requests[0]?.system).toBe('sys');
  });
});
