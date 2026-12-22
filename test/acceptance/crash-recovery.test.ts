import { spawn } from 'node:child_process';
import { contextDefault, deriveMessages } from '@unagent/plugin-context-default';
import { loopDefault } from '@unagent/plugin-loop-default';
import { promptDefault } from '@unagent/plugin-prompt-default';
import { workspaceLocal } from '@unagent/plugin-workspace-local';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { asSessionId, type SessionEvent, type SessionId } from '@unagent/contracts';
import { createKernel, projectSnapshot, type Kernel } from '@unagent/kernel';
import { storeJsonl } from '@unagent/plugin-store-jsonl';
import { FakeModel, acceptAllValidator, allowAll, echoTool, eventTypes, eventsOfType, say, servicePlugin, toolsPlugin } from '@unagent/testkit';
import { afterEach, describe, expect, it } from 'vitest';

const CHILD = join(import.meta.dirname, 'crash-child.ts');

const kernels: Kernel[] = [];
afterEach(async () => {
  for (const kernel of kernels.splice(0)) await kernel.dispose();
});

/** Starts the child, waits for it to reach `point`, then SIGKILLs it. */
const crashAt = async (point: 'A' | 'B' | 'C' | 'D'): Promise<{ dir: string; sessionId: SessionId }> => {
  const dir = await mkdtemp(join(tmpdir(), 'unagent-crash-'));
  const child = spawn(process.execPath, [CHILD, dir, point], { stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
  const line = await new Promise<string>((resolve, reject) => {
    let out = '';
    child.stdout.on('data', (chunk: Buffer) => {
      out += chunk.toString();
      if (out.includes('\n')) resolve(out.split('\n')[0] ?? '');
    });
    child.on('exit', (code) => reject(new Error(`child exited early (${code}): ${stderr}`)));
  });
  const exited = new Promise((resolve) => child.on('exit', resolve));
  child.kill('SIGKILL');
  await exited;
  return { dir, sessionId: asSessionId((JSON.parse(line) as { sessionId: string }).sessionId) };
};

const crashOnCompletionNotification = async (): Promise<{ dir: string; sessionId: SessionId }> => {
  const dir = await mkdtemp(join(tmpdir(), 'unagent-crash-notify-'));
  const child = spawn(process.execPath, [CHILD, dir, 'E'], { stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    child.on('exit', (code, signal) => resolve({ code, signal }));
  });
  const line = await new Promise<string>((resolve, reject) => {
    let out = '';
    child.stdout.on('data', (chunk: Buffer) => {
      out += chunk.toString();
      if (out.includes('\n')) resolve(out.split('\n')[0] ?? '');
    });
    child.on('exit', (code) => reject(new Error(`child exited before completion notification (${code}): ${stderr}`)));
  });
  const exit = await exited;
  if (exit.signal !== 'SIGKILL') {
    throw new Error(`expected SIGKILL after turn/completed, got code=${exit.code} signal=${exit.signal}: ${stderr}`);
  }
  return { dir, sessionId: asSessionId((JSON.parse(line) as { sessionId: string }).sessionId) };
};

const restart = async (dir: string, model: FakeModel): Promise<Kernel> => {
  const kernel = await createKernel({
    plugins: [
      { plugin: storeJsonl, config: { dir } },
      { plugin: loopDefault },
      { plugin: contextDefault },
      { plugin: workspaceLocal },
      { plugin: promptDefault },
      servicePlugin('model', model),
      servicePlugin('validator', acceptAllValidator),
      servicePlugin('approver', { request: allowAll }),
      toolsPlugin([echoTool, { ...echoTool, name: 'block' }]),
    ],
  });
  kernels.push(kernel);
  return kernel;
};

/** Every issued tool call has exactly one result; every turn closes exactly once. */
const expectConsistent = (events: readonly SessionEvent[]): void => {
  const calls = eventsOfType(events, 'model/message').flatMap((event) => event.message.toolCalls.map((call) => call.id));
  expect(eventsOfType(events, 'tool/result').map((event) => event.callId).sort()).toEqual([...calls].sort());
  expect(eventsOfType(events, 'turn/completed').map((event) => event.turnId)).toEqual(eventsOfType(events, 'turn/started').map((event) => event.turnId));
  expect(events.map((event) => event.seq)).toEqual(events.map((_, index) => index + 1));
};

/** Resumes, waits for any re-queued turn, then continues the conversation (script 3). */
const resumeAndContinue = async (dir: string, sessionId: SessionId) => {
  const model = new FakeModel([say('after restart'), say('continued')]);
  const kernel = await restart(dir, model);
  const { session, recovery } = await kernel.sessions.resume(sessionId);
  await session.whenIdle();
  await session.submit('are you there?', 'test');
  await session.whenIdle();
  expectConsistent(session.log.events);
  const lastRequest = model.requests.at(-1)?.messages ?? [];
  expect(lastRequest[0]).toEqual({ role: 'user', content: 'hello' });
  expect(lastRequest.at(-1)).toEqual({ role: 'user', content: 'are you there?' });
  return { session, recovery: recovery ?? undefined, model };
};

const tailTypes = (events: readonly SessionEvent[], from: number): string[] => eventTypes(events.filter((event) => event.seq > from));

describe('acceptance: kill -9 and resume (script 3)', () => {
  it('A. model streaming: closes the open turn; streamed text of the attempt is lost', async () => {
    const { dir, sessionId } = await crashAt('A');
    const { session, recovery } = await resumeAndContinue(dir, sessionId);
    const created = eventsOfType(session.log.events, 'session/resumed')[0];
    expect(recovery).toMatchObject({ interruptedCalls: [], expiredApprovals: [], requeued: [] });
    expect(eventTypes(session.log.events.slice(0, (created?.seq ?? 0)))).toEqual([
      'session/created', 'input/accepted', 'turn/started', 'step/started', 'turn/completed', 'session/resumed',
    ]);
    expect(eventsOfType(session.log.events, 'turn/completed')[0]?.outcome).toEqual({ status: 'interrupted', reason: 'crash' });
    expect(JSON.stringify(session.log.events)).not.toContain('streaming...');
  });

  it('B. waiting for approval: expires it and reports the call as not executed', async () => {
    const { dir, sessionId } = await crashAt('B');
    const { session, recovery } = await resumeAndContinue(dir, sessionId);
    expect(recovery?.interruptedCalls).toEqual(['cB']);
    expect(recovery?.expiredApprovals).toHaveLength(1);
    const requested = eventsOfType(session.log.events, 'approval/requested')[0];
    expect(tailTypes(session.log.events, requested?.seq ?? 0).slice(0, 4)).toEqual(['approval/resolved', 'tool/result', 'turn/completed', 'session/resumed']);
    expect(eventsOfType(session.log.events, 'approval/resolved')[0]).toMatchObject({ decision: 'expired', by: 'kernel:resume' });
    expect(eventsOfType(session.log.events, 'tool/result')[0]?.result).toMatchObject({ code: 'interrupted', message: expect.stringContaining('not executed') });
    expect(eventsOfType(session.log.events, 'tool/started')).toEqual([]);
  });

  it('C. tool executing: reports the call as possibly partial and never re-runs it', async () => {
    const { dir, sessionId } = await crashAt('C');
    const { session, recovery } = await resumeAndContinue(dir, sessionId);
    expect(recovery?.interruptedCalls).toEqual(['cC']);
    const started = eventsOfType(session.log.events, 'tool/started');
    expect(started.map((event) => event.callId)).toEqual(['cC']);
    expect(tailTypes(session.log.events, started[0]?.seq ?? 0).slice(0, 3)).toEqual(['tool/result', 'turn/completed', 'session/resumed']);
    expect(eventsOfType(session.log.events, 'tool/result')[0]?.result).toMatchObject({ message: expect.stringContaining('may have partially executed') });
  });

  it('D. half-written turn/completed: truncates the record, logs the repair and closes the turn', async () => {
    const { dir, sessionId } = await crashAt('D');
    const file = join(dir, sessionId, 'events.jsonl');
    const text = await readFile(file, 'utf8');
    const lastLineStart = text.slice(0, -1).lastIndexOf('\n') + 1;
    expect(text.slice(lastLineStart)).toContain('"turn/completed"');
    await writeFile(file, text.slice(0, lastLineStart + 20));
    const { session, recovery } = await resumeAndContinue(dir, sessionId);
    expect(recovery?.interruptedCalls).toEqual([]);
    const repaired = eventsOfType(session.log.events, 'log/repaired')[0];
    expect(repaired?.droppedBytes).toBe(20);
    expect(tailTypes(session.log.events, (repaired?.seq ?? 0) - 1).slice(0, 3)).toEqual(['log/repaired', 'turn/completed', 'session/resumed']);
    expect(eventsOfType(session.log.events, 'tool/result')[0]?.result).toEqual({ status: 'ok', output: { text: 'x' } });
  });

  it('E. SIGKILL immediately after turn/completed notification keeps the answer and completion', async () => {
    const { dir, sessionId } = await crashOnCompletionNotification();
    const model = new FakeModel([say('after restart')]);
    const kernel = await restart(dir, model);
    const { session, recovery } = await kernel.sessions.resume(sessionId);
    await session.whenIdle();

    expect(recovery).toMatchObject({ interruptedCalls: [], expiredApprovals: [], requeued: [] });
    const completed = eventsOfType(session.log.events, 'turn/completed');
    expect(completed).toHaveLength(1);
    expect(completed[0]?.outcome).toEqual({ status: 'completed' });
    const answer = eventsOfType(session.log.events, 'model/message').find(
      (event) => event.turnId === completed[0]?.turnId && !event.partial,
    );
    expect(answer?.type).toBe('model/message');
    if (answer?.type !== 'model/message') throw new Error('missing durable final answer');
    expect(answer.message.text).toBe('the answer that survives an immediate kill');
    expect(session.log.events.map((event) => event.seq)).toEqual(session.log.events.map((_, index) => index + 1));
  });
});

describe('acceptance: replay (script 6)', () => {
  it('rebuilds the same client view and model history from the log on disk', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'unagent-replay-'));
    const model = new FakeModel([
      { events: [{ type: 'text.delta', text: 'calling' }, { type: 'tool.call', id: 'c1', name: 'echo', args: { text: 'hi' } }, { type: 'finish', reason: 'tool_use' }] },
      say('done'),
    ]);
    const kernel = await restart(dir, model);
    const session = await kernel.sessions.create({ cwd: process.cwd() });
    await session.submit('hello', 'test');
    await session.whenIdle();
    const online = { snapshot: projectSnapshot(session.log.events, 'idle'), messages: deriveMessages(session.log.events) };
    await session.log.flush();
    const stored = await (await kernel.profile.get('store').open(session.id)).load();
    expect(projectSnapshot(stored.events, 'idle')).toEqual(online.snapshot);
    expect(deriveMessages(stored.events)).toEqual(online.messages);
    expect(online.snapshot.transcript).toEqual([
      { kind: 'user', text: 'hello' },
      { kind: 'assistant', text: 'calling', partial: false, source: 'text' },
      { kind: 'tool', callId: 'c1', name: 'echo', status: 'ok', summary: '{"text":"hi"}' },
      { kind: 'assistant', text: 'done', partial: false, source: 'text' },
    ]);
  });
});
