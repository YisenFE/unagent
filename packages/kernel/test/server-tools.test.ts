import type { ModelProvider, ToolDefinition } from '@unagent/contracts';
import { FakeModel, callTool, say, testProfile } from '@unagent/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { createKernel, type Kernel } from '../src/index.ts';

const kernels: Kernel[] = [];
afterEach(async () => {
  for (const kernel of kernels.splice(0)) await kernel.dispose();
});

/** A FakeModel that says it runs web_search itself. */
const withServerSearch = (model: FakeModel): ModelProvider => Object.assign(Object.create(model) as FakeModel, { serverTools: ['web_search'], stream: model.stream.bind(model) });

const fetchTool: ToolDefinition = {
  name: 'fetch', description: 'Fetches.', input: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] }, annotations: {},
  sessionAllowKey: (input) => new URL((input as { url: string }).url).hostname,
  execute: async () => ({ status: 'ok', output: 'page' }),
};

describe('provider-run tools', () => {
  it('lists the provider\'s server tools in the request until the user denies them', async () => {
    const model = new FakeModel([say('a'), say('b')]);
    const { plugins } = testProfile({ model: withServerSearch(model) });
    const kernel = await createKernel({ plugins });
    kernels.push(kernel);
    const session = await kernel.sessions.create({ cwd: '/w' });
    await session.submit('one', 'test');
    await session.whenIdle();
    expect(model.requests[0]?.serverTools).toEqual(['web_search']);
    await session.setApprovalPolicy({ allowTools: [], denyTools: ['web_search'] }, 'test');
    await session.submit('two', 'test');
    await session.whenIdle();
    expect(model.requests[1]?.serverTools).toBeUndefined();
  });

  it('offers none in read-only mode', async () => {
    const model = new FakeModel([say('a')]);
    const { plugins } = testProfile({ model: withServerSearch(model) });
    const kernel = await createKernel({ plugins });
    kernels.push(kernel);
    const session = await kernel.sessions.create({ cwd: '/w' });
    await session.setApprovalPolicy({ mode: 'read-only', allowTools: [], denyTools: [] }, 'test');
    await session.submit('one', 'test');
    await session.whenIdle();
    expect(model.requests[0]?.serverTools).toBeUndefined();
  });
});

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
