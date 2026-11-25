import type { ModelProvider } from '@unagent/contracts';
import { FakeModel, say, testProfile } from '@unagent/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { createKernel, type Kernel } from '../src/index.ts';

const kernels: Kernel[] = [];
afterEach(async () => {
  for (const kernel of kernels.splice(0)) await kernel.dispose();
});

/** A FakeModel that says it runs web_search itself. */
const withServerSearch = (model: FakeModel): ModelProvider => Object.assign(Object.create(model) as FakeModel, { serverTools: ['web_search'], stream: model.stream.bind(model) });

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
    // The model is told about the search it cannot see in its tool list.
    expect(model.requests[0]?.system).toContain('You can search the web directly');
    await session.setApprovalPolicy({ allowTools: [], denyTools: ['web_search'] }, 'test');
    await session.submit('two', 'test');
    await session.whenIdle();
    expect(model.requests[1]?.serverTools).toBeUndefined();
    expect(model.requests[1]?.system ?? '').not.toContain('search the web');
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
