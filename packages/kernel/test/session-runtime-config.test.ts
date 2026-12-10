import { definePlugin, type AgentLoop, type PluginEntry, type TurnHandle } from '@unagent/contracts';
import { FakeModel, MemorySessionStore, say, testProfile } from '@unagent/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { createKernel, type Kernel } from '../src/index.ts';

const kernels: Kernel[] = [];
afterEach(async () => {
  for (const kernel of kernels.splice(0)) await kernel.dispose();
});

const recordingLoop = (seen: Array<number | null | undefined>): PluginEntry => ({
  plugin: definePlugin({
    name: 'recording-loop',
    provides: ['agentLoop'],
    resolveConfig: () => undefined,
    apply: (ctx) => {
      const loop: AgentLoop = {
        contract: 'agent-loop@1',
        async runTurn(turn: TurnHandle) {
          seen.push(Object.prototype.hasOwnProperty.call(turn, 'maxSteps') ? turn.maxSteps : undefined);
          return { status: 'completed' };
        },
      };
      ctx.provide('agentLoop', loop);
    },
  }),
});

const boot = async (options: {
  session?: Parameters<typeof createKernel>[0]['session'];
  loop?: PluginEntry;
  store?: MemorySessionStore;
} = {}) => {
  const { plugins, store } = testProfile({
    model: new FakeModel([say('done')]),
    ...(options.loop === undefined ? {} : { loop: options.loop }),
    ...(options.store === undefined ? {} : { store: options.store }),
  });
  const kernel = await createKernel({
    plugins,
    ...(options.session === undefined ? {} : { session: options.session }),
  });
  kernels.push(kernel);
  return { kernel, store: store as MemorySessionStore };
};

describe('per-session runtime config (Codex-style fresh settings)', () => {
  it('forwards resolved maxSteps to the turn handle and snapshots it in session/created', async () => {
    const seen: Array<number | null | undefined> = [];
    const { kernel } = await boot({ session: () => ({ maxSteps: 3 }), loop: recordingLoop(seen) });
    const session = await kernel.sessions.create({ cwd: '/w' });
    await session.submit('go', 'test');
    await session.whenIdle();

    expect(seen).toEqual([3]);
    expect(session.runtimeConfig.maxSteps).toBe(3);
    const created = session.log.events.find((event) => event.type === 'session/created');
    expect(created?.type).toBe('session/created');
    if (created?.type === 'session/created') expect(created.runtimeConfig?.maxSteps).toBe(3);
  });

  it('leaves maxSteps absent on the handle when the resolver omits it (loop config stays authoritative)', async () => {
    const seen: Array<number | null | undefined> = [];
    const { kernel } = await boot({ session: () => ({}), loop: recordingLoop(seen) });
    const session = await kernel.sessions.create({ cwd: '/w' });
    await session.submit('go', 'test');
    await session.whenIdle();

    expect(seen).toEqual([undefined]);
    expect(session.runtimeConfig.maxSteps).toBeUndefined();
  });

  it('seeds approval mode for info() without presenting it as a user override', async () => {
    const { kernel } = await boot({ session: () => ({ approvalMode: 'allow-all' }) });
    const session = await kernel.sessions.create({ cwd: '/w' });

    expect(session.info().approval?.mode).toBe('allow-all');
    expect(session.info().sessionApproval).toBeNull();
  });

  it('lets a logged user approval policy win over the settings seed', async () => {
    const { kernel } = await boot({ session: () => ({ approvalMode: 'allow-all' }) });
    const session = await kernel.sessions.create({ cwd: '/w' });

    await session.setApprovalPolicy({ mode: 'ask', allowTools: [], denyTools: [] }, 'test');

    expect(session.info().sessionApproval?.mode).toBe('ask');
    expect(session.info().approval?.mode).toBe('ask');
  });

  it('isolates sessions resolved with different values', async () => {
    let current = 3;
    const { kernel } = await boot({ session: () => ({ maxSteps: current, approvalMode: 'ask' }) });
    const first = await kernel.sessions.create({ cwd: '/w' });
    current = 9;
    const second = await kernel.sessions.create({ cwd: '/w' });

    expect(first.runtimeConfig.maxSteps).toBe(3);
    expect(second.runtimeConfig.maxSteps).toBe(9);
    expect(first.runtimeConfig).not.toBe(second.runtimeConfig);
  });

  it('pins the snapshot on resume even when a later resolver returns different settings', async () => {
    const store = new MemorySessionStore();
    const first = await boot({ store, session: () => ({ maxSteps: 3, approvalMode: 'allow-all' }) });
    const session = await first.kernel.sessions.create({ cwd: '/w' });
    const id = session.id;

    const second = await boot({ store, session: () => ({ maxSteps: 99, approvalMode: 'ask' }) });
    const { session: resumed } = await second.kernel.sessions.resume(id);

    expect(resumed.runtimeConfig.maxSteps).toBe(3);
    expect(resumed.info().approval?.mode).toBe('allow-all');
  });
});
