import type { ToolDefinition } from '@unagent/contracts';
import { FakeModel, callTool, say, testProfile } from '@unagent/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { createKernel, type Kernel } from '../src/index.ts';

const kernels: Kernel[] = [];
afterEach(async () => {
  for (const kernel of kernels.splice(0)) await kernel.dispose();
});

const fetchTool: ToolDefinition = {
  name: 'fetch', description: 'Fetches.', input: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] }, annotations: {},
  sessionAllowKey: (input) => new URL((input as { url: string }).url).hostname,
  execute: async () => ({ status: 'ok', output: 'page' }),
};

describe('session allows keyed by the tool', () => {
  it('remembers "allow for this session" per key, not per tool', async () => {
    const model = new FakeModel([
      callTool('fetch', { url: 'https://a.example/1' }, 'c1'),
      callTool('fetch', { url: 'https://a.example/2' }, 'c2'),
      callTool('fetch', { url: 'https://b.example/' }, 'c3'),
      say('done'),
    ]);
    const asked: string[] = [];
    const { plugins } = testProfile({ model, tools: [fetchTool], approver: async (request) => {
      asked.push((request.args as { url: string }).url);
      return { decision: 'allow', scope: 'session', by: 'test' };
    } });
    const kernel = await createKernel({ plugins });
    kernels.push(kernel);
    const session = await kernel.sessions.create({ cwd: '/w' });
    await session.submit('go', 'test');
    await session.whenIdle();
    expect(asked).toEqual(['https://a.example/1', 'https://b.example/']);
  });
});
