import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { FakeModel, say } from '@unagent/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { startTestDaemon, type TestDaemon } from '../../../test/support/daemon.ts';

let daemon: TestDaemon | undefined;
// A real, resolved directory so workspace opening works on Windows (where
// `/tmp` is not an absolute path) and on macOS (where /tmp is a symlink to
// /private/tmp and the workspace stores the real path).
const testCwd = realpathSync(tmpdir());
afterEach(async () => {
  await daemon?.stop();
  daemon = undefined;
});

describe('session.list', () => {
  it('summarizes created sessions with cwd and the first user prompt', async () => {
    daemon = await startTestDaemon({ model: new FakeModel([say('done')]) });
    const raw = await daemon.connect();
    await raw.initialize();
    const { sessionId } = await raw.client.call('session.create', { cwd: testCwd });
    await raw.client.call('turn.submit', { sessionId, text: 'remember this resume summary' });
    await raw.waitFor('turn/completed');

    const { sessions } = await raw.client.call('session.list', {});
    const mine = sessions.find((session) => session.id === sessionId);
    expect(mine).toMatchObject({ id: sessionId, cwd: testCwd, preview: 'remember this resume summary' });
    expect(typeof mine?.createdAt).toBe('number');
    expect(typeof mine?.updatedAt).toBe('number');

    const filtered = await raw.client.call('session.list', { cwd: '/definitely/not/here' });
    expect(filtered.sessions).toEqual([]);
    const inTmp = await raw.client.call('session.list', { cwd: testCwd });
    expect(inTmp.sessions.some((session) => session.id === sessionId)).toBe(true);
  });

  it('includes sessions before any prompt as empty previews', async () => {
    daemon = await startTestDaemon({ model: new FakeModel() });
    const raw = await daemon.connect();
    await raw.initialize();
    const { sessionId } = await raw.client.call('session.create', { cwd: testCwd });
    const { sessions } = await raw.client.call('session.list', {});
    expect(sessions.some((session) => session.id === sessionId && session.preview === undefined)).toBe(true);
  });
});
