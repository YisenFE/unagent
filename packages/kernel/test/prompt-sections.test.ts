import { definePlugin } from '@unagent/contracts';
import { FakeModel, say, testProfile } from '@unagent/testkit';
import { describe, expect, it } from 'vitest';
import { createKernel } from '../src/index.ts';

describe('prompt sections', () => {
  it('adds what plugins return to every request, rebuilt each time, and skips a failing one', async () => {
    let skills = 'none';
    const sections = definePlugin({
      name: 'sections', resolveConfig: () => undefined,
      apply(ctx) {
        ctx.section(async ({ cwd }) => `# Skills in ${cwd}\n${skills}`);
        ctx.section(async () => { throw new Error('broken'); });
        ctx.section(async () => null);
      },
    });
    const model = new FakeModel([say('a'), say('b')]);
    const { plugins } = testProfile({ model });
    const kernel = await createKernel({ plugins: [...plugins, { plugin: sections }] });
    const session = await kernel.sessions.create({ cwd: '/w' });
    await session.submit('one', 'test');
    await session.whenIdle();
    skills = 'pdf: read PDFs';
    await session.submit('two', 'test');
    await session.whenIdle();
    expect(model.requests[0]?.system).toBe('# Skills in /w\nnone');
    expect(model.requests[1]?.system).toBe('# Skills in /w\npdf: read PDFs');
    await kernel.dispose();
  });
});
