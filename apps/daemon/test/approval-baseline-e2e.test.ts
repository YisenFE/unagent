import type { ToolDefinition } from '@unagent/contracts';
import { approvalClient } from '@unagent/plugin-approval-client';
import { callTool, FakeModel, say, testProfile } from '@unagent/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { createKernel, type Kernel } from '@unagent/kernel';
import { provideApprovalSession } from '../src/session-services.ts';

const kernels: Kernel[] = [];
afterEach(async () => {
  for (const kernel of kernels.splice(0)) await kernel.dispose();
});

type ApprovalConfig = { mode: 'ask' | 'read-only' | 'allow-all'; allowTools: string[]; denyTools: string[] };

/**
 * Boots the real approval-client plugin (shared hub + root approver) with a
 * root/startup baseline, then lets the daemon hook shadow the approver with a
 * fresh per-session baseline. This pins the replacement semantics: lists in the
 * new settings govern the new session instead of unioning with startup lists.
 */
const boot = async (rootConfig: ApprovalConfig, freshBaseline: ApprovalConfig) => {
  let calls = 0;
  const probe: ToolDefinition = {
    name: 'probe',
    description: 'A probe tool.',
    input: { type: 'object', properties: {}, required: [] },
    annotations: { readOnly: true },
    execute: async () => {
      calls += 1;
      return { status: 'ok', output: 'ran' };
    },
  };
  const { plugins } = testProfile({
    model: new FakeModel([callTool('probe', {}, 'c1'), say('done')]),
    tools: [probe],
    approver: null,
  });
  const kernel = await createKernel({
    plugins: [...plugins, { plugin: approvalClient, config: rootConfig }],
    session: () => ({ approvalBaseline: freshBaseline }),
    provideSessionServices: provideApprovalSession,
  });
  kernels.push(kernel);
  return { kernel, calls: () => calls };
};

describe('per-session approval baseline end to end', () => {
  it('lets a fresh deny list replace a startup allow list and denies the tool', async () => {
    const { kernel, calls } = await boot(
      { mode: 'ask', allowTools: ['probe'], denyTools: [] },
      { mode: 'ask', allowTools: [], denyTools: ['probe'] },
    );
    const session = await kernel.sessions.create({ cwd: '/w' });
    await session.submit('go', 'test');
    await session.whenIdle();

    expect(calls()).toBe(0);
    const result = session.log.events.find((event) => event.type === 'tool/result');
    expect(result).toMatchObject({ type: 'tool/result', result: { status: 'error' } });
  });

  it('lets a fresh allow list grant a tool the startup baseline did not', async () => {
    const { kernel, calls } = await boot(
      { mode: 'ask', allowTools: [], denyTools: [] },
      { mode: 'ask', allowTools: ['probe'], denyTools: [] },
    );
    const session = await kernel.sessions.create({ cwd: '/w' });
    await session.submit('go', 'test');
    await session.whenIdle();

    expect(calls()).toBe(1);
    const result = session.log.events.find((event) => event.type === 'tool/result');
    expect(result).toMatchObject({ type: 'tool/result', result: { status: 'ok' } });
  });
});
