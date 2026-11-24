import { PassThrough } from 'node:stream';
import { multiagentDefault } from '@unagent/plugin-multiagent-default';
import { FakeModel, callTool, echoTool, say } from '@unagent/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { startTestDaemon, type TestDaemon } from '../../../test/support/daemon.ts';
import { TuiApp } from '../src/index.ts';
import { VirtualTerminal } from './vt.ts';

let daemon: TestDaemon | undefined;
let app: TuiApp | undefined;
afterEach(async () => {
  app?.close();
  await daemon?.stop();
  app = undefined;
  daemon = undefined;
});

const until = async (check: () => boolean, show: () => string): Promise<void> => {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > 5_000) throw new Error(`timed out; screen:\n${show()}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

const writeTool = { ...echoTool, name: 'write', annotations: { destructive: true } };

describe('subagent approvals in the TUI', () => {
  it('shows which subagent asks for permission and sends the answer to that subagent', async () => {
    const model = new FakeModel([
      callTool('agent', { task: 'write the file', name: 'writer', tools: ['write'] }, 'c1'),
      callTool('write', { text: 'hello' }, 'w1'),
      say('CHILD-WROTE'),
      say('PARENT-DONE'),
    ]);
    daemon = await startTestDaemon({ model, tools: [writeTool], extra: [{ plugin: multiagentDefault }] });
    const input = new PassThrough();
    const output = new PassThrough();
    const vt = new VirtualTerminal(100);
    output.on('data', (chunk: Buffer) => vt.write(chunk.toString('utf8')));
    app = new TuiApp({ socketPath: daemon.server.socketPath, cwd: '/tmp', input, output, interactive: true, color: false, columns: () => 100 });
    await app.start();
    const screen = (): string => vt.screen().join('\n');

    input.write('delegate\r');
    // The parent's own delegation call needs approval first.
    await until(() => screen().includes('Allow agent'), screen);
    expect(screen()).not.toContain('asks for permission');
    input.write('y');

    await until(() => screen().includes('asks for permission'), screen);
    expect(screen()).toMatch(/subagent writer \(session [0-9a-f]{8}\) asks for permission/);
    expect(screen()).toContain('Allow write {"text":"hello"}');
    expect(screen()).toMatch(/● writer {2}waiting for approval \d+s/);
    expect(screen()).toContain('task: write the file');
    input.write('y');

    await until(() => screen().includes('PARENT-DONE'), screen);
    expect(screen()).toContain('[writer]');
    expect(screen()).toContain('✓ answered');
    const child = daemon.kernel.sessions.tree.descendants(app.client.sessionId as never)[0];
    const childSession = child === undefined ? undefined : daemon.kernel.sessions.tree.session(child.sessionId);
    const resolved = childSession?.log.events.find((event) => event.type === 'approval/resolved');
    expect(resolved).toMatchObject({ decision: 'allow', by: 'local-1' });
  });

  it('sends pending subagent approvals to a client that attaches while they wait', async () => {
    const model = new FakeModel([
      callTool('agent', { task: 't', name: 'late', tools: ['write'] }, 'c1'),
      callTool('write', { text: 'x' }, 'w1'),
      say('child'),
      say('parent'),
    ]);
    daemon = await startTestDaemon({ model, tools: [writeTool], extra: [{ plugin: multiagentDefault }] });
    const first = await daemon.connect();
    await first.initialize();
    const { sessionId } = await first.client.call('session.create', { cwd: '/tmp' });
    await first.client.call('turn.submit', { sessionId, text: 'go' });
    const agentApproval = await first.waitFor('approval/requested');
    if (agentApproval.type !== 'approval/requested') throw new Error('unexpected');
    await first.client.call('approval.respond', { sessionId, requestId: agentApproval.requestId, decision: 'allow', scope: 'once' });
    await until(() => daemon?.kernel.sessions.tree.descendants(sessionId).length === 1, () => 'no subagent');
    const ref = daemon.kernel.sessions.tree.descendants(sessionId)[0];
    const child = ref === undefined ? undefined : daemon.kernel.sessions.tree.session(ref.sessionId);
    await until(() => child?.log.events.some((event) => event.type === 'approval/requested') === true, () => 'no child approval');

    const second = await daemon.connect();
    await second.initialize();
    const attached = await second.client.call('session.attach', { sessionId, afterSeq: 0 });
    expect(attached.subagents).toEqual([
      {
        subagent: expect.objectContaining({ name: 'late', depth: 1, parentId: sessionId }), state: 'running', pendingApprovals: [expect.objectContaining({ name: 'write' })],
        progress: expect.objectContaining({ task: 't', running: true, pendingApprovals: 1, activeTool: expect.objectContaining({ name: 'write' }) }),
      },
    ]);
  });
});
