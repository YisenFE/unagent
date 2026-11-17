import { stat } from 'node:fs/promises';
import { FakeModel, callTool, echoTool, hang, say } from '@unagent/testkit';
import { RemoteError } from '@unagent/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import { startTestDaemon, type TestDaemon } from '../../../test/support/daemon.ts';

let daemon: TestDaemon | undefined;
afterEach(async () => {
  await daemon?.stop();
  daemon = undefined;
});

const writeTool = { ...echoTool, name: 'write', annotations: { destructive: true } };

describe('daemon protocol', () => {
  it('creates the socket with mode 0600 and requires initialize first', async () => {
    daemon = await startTestDaemon({ model: new FakeModel() });
    expect((await stat(daemon.server.socketPath)).mode & 0o777).toBe(0o600);
    const raw = await daemon.connect();
    const error = await raw.client.call('session.create', { cwd: '/tmp' }).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(RemoteError);
    expect((error as RemoteError).data).toEqual({ kind: 'not_initialized', retryable: false });
  });

  it('rejects unsupported protocol versions and ignores unknown fields', async () => {
    daemon = await startTestDaemon({ model: new FakeModel([say('hi')]) });
    const raw = await daemon.connect();
    const bad = await raw.client.call('initialize', { protocolVersion: 99, client: { name: 't' }, capabilities: [] }).catch((cause: unknown) => cause);
    expect((bad as RemoteError).data?.kind).toBe('version_unsupported');
    const ok = await raw.peer.request('initialize', { protocolVersion: 1, client: { name: 't', future: true }, capabilities: ['x'], extra: 1 });
    expect(ok).toMatchObject({ protocolVersion: 1, capabilities: ['approval.multi-client'] });
    const created = await raw.peer.request('session.create', { cwd: '/tmp', someNewOption: 'ignored' });
    expect(created).toMatchObject({ state: 'idle', lastSeq: 1 });
  });

  it('streams a turn to the client and interrupts it over the protocol (script 2)', async () => {
    const model = new FakeModel([hang([{ type: 'text.delta', text: 'thinking' }])]);
    daemon = await startTestDaemon({ model });
    const raw = await daemon.connect();
    await raw.initialize();
    const { sessionId } = await raw.client.call('session.create', { cwd: '/tmp' });
    const hanging = model.hanging();
    await raw.client.call('turn.submit', { sessionId, text: 'go' });
    await hanging;
    expect(raw.deltas).toEqual(['thinking']);
    expect(await raw.client.call('turn.interrupt', { sessionId })).toEqual({ interrupted: true });
    const done = await raw.waitFor('turn/completed');
    expect(done).toMatchObject({ outcome: { status: 'interrupted', reason: 'user' } });
  });

  it('keeps the turn running when the client disconnects and replays missed events on reattach', async () => {
    const model = new FakeModel([callTool('write', { text: 'x' }, 'c1'), say('finished')]);
    daemon = await startTestDaemon({ model, tools: [writeTool] });
    const first = await daemon.connect();
    await first.initialize();
    const { sessionId } = await first.client.call('session.create', { cwd: '/tmp' });
    await first.client.call('turn.submit', { sessionId, text: 'go' });
    const approval = await first.waitFor('approval/requested');
    const seenSeq = approval.seq;
    first.close();

    const second = await daemon.connect();
    await second.initialize();
    const attached = await second.client.call('session.attach', { sessionId, afterSeq: seenSeq });
    expect(attached.events).toEqual([]);
    expect(attached.state).toBe('running');
    if (approval.type !== 'approval/requested') throw new Error('unexpected event');
    await second.client.call('approval.respond', { sessionId, requestId: approval.requestId, decision: 'allow', scope: 'once' });
    await second.waitFor('turn/completed');
    const types = second.events.map((event) => event.type);
    expect(types).toEqual(['approval/resolved', 'tool/started', 'tool/result', 'step/started', 'model/message', 'turn/completed']);
    expect(second.events[0]?.seq).toBe(seenSeq + 1);
  });

  it('accepts only the first of two concurrent approval responses', async () => {
    const model = new FakeModel([callTool('write', { text: 'x' }, 'c1'), say('done')]);
    daemon = await startTestDaemon({ model, tools: [writeTool] });
    const a = await daemon.connect();
    const b = await daemon.connect();
    await Promise.all([a.initialize(), b.initialize()]);
    const { sessionId } = await a.client.call('session.create', { cwd: '/tmp' });
    await b.client.call('session.attach', { sessionId, afterSeq: 0 });
    await a.client.call('turn.submit', { sessionId, text: 'go' });
    const approval = await b.waitFor('approval/requested');
    if (approval.type !== 'approval/requested') throw new Error('unexpected event');
    const answers = await Promise.allSettled([
      a.client.call('approval.respond', { sessionId, requestId: approval.requestId, decision: 'deny', scope: 'once' }),
      b.client.call('approval.respond', { sessionId, requestId: approval.requestId, decision: 'allow', scope: 'once' }),
    ]);
    expect(answers.map((answer) => answer.status)).toEqual(['fulfilled', 'rejected']);
    expect(((answers[1] as PromiseRejectedResult).reason as RemoteError).data?.kind).toBe('approval_not_pending');
    const resolved = await b.waitFor('approval/resolved');
    expect(resolved).toMatchObject({ decision: 'deny', by: 'local-1' });
    await b.waitFor('turn/completed');
    expect(b.events.filter((event) => event.type === 'approval/resolved')).toHaveLength(1);
  });
});
