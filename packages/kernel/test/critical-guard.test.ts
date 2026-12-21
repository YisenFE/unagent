import type { ApprovalRequest, ToolDefinition } from '@unagent/contracts';
import { FakeModel, callTool, say, testProfile } from '@unagent/testkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createKernel, type Kernel } from '../src/index.ts';

const shellTool: ToolDefinition = {
  name: 'shell',
  description: 'run a shell command',
  input: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'], additionalProperties: false },
  annotations: { destructive: true },
  execute: async () => ({ status: 'ok', output: 'done' }),
};

const kernels: Kernel[] = [];
afterEach(async () => { for (const kernel of kernels.splice(0)) await kernel.dispose(); });

describe('critical-path guard in the pipeline', () => {
  it('attaches the guard to requests and events and never caches a guarded allow', async () => {
    const requests: ApprovalRequest[] = [];
    const approver = vi.fn(async (request: ApprovalRequest) => {
      requests.push(request);
      return { decision: 'allow' as const, scope: 'session' as const, by: 'tester' };
    });
    const model = new FakeModel([
      callTool('shell', { command: 'rm -rf /' }, 'c1'),
      say('ok'),
      callTool('shell', { command: 'rm -rf /etc' }, 'c2'),
      say('done'),
    ]);
    const { plugins } = testProfile({ model, tools: [shellTool], approver });
    const kernel = await createKernel({ plugins });
    kernels.push(kernel);
    const session = await kernel.sessions.create({ cwd: '/w' });
    await session.submit('go', 'test');
    await session.whenIdle();
    await session.submit('again', 'test');
    await session.whenIdle();

    expect(requests).toHaveLength(2);
    expect(requests[0]?.guard).toMatchObject({ kind: 'critical-removal' });
    expect(requests[1]?.guard).toMatchObject({ kind: 'critical-removal' });
    const requested = session.log.events.filter((e) => e.type === 'approval/requested');
    expect(requested).toHaveLength(2);
    expect(requested[0]).toMatchObject({ guard: { kind: 'critical-removal' } });
  });

  it('does not guard ordinary shell commands', async () => {
    const requests: ApprovalRequest[] = [];
    const approver = vi.fn(async (request: ApprovalRequest) => {
      requests.push(request);
      return { decision: 'allow' as const, scope: 'once' as const, by: 'tester' };
    });
    const model = new FakeModel([callTool('shell', { command: 'rm -rf /tmp/build' }, 'c1'), say('ok')]);
    const { plugins } = testProfile({ model, tools: [shellTool], approver });
    const kernel = await createKernel({ plugins });
    kernels.push(kernel);
    const session = await kernel.sessions.create({ cwd: '/w' });
    await session.submit('go', 'test');
    await session.whenIdle();
    expect(requests).toHaveLength(1);
    expect(requests[0]?.guard).toBeUndefined();
  });
});
