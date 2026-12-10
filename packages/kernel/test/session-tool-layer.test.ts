import type { ToolDefinition } from '@unagent/contracts';
import { say, testProfile } from '@unagent/testkit';
import { FakeModel } from '@unagent/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { createKernel, type Kernel } from '../src/index.ts';

const kernels: Kernel[] = [];
afterEach(async () => {
  for (const kernel of kernels.splice(0)) await kernel.dispose();
});

/**
 * Every session owns a private tool layer over the profile registry. Tools a
 * session-scoped contributor (for example per-session MCP sync) registers must
 * be visible only to that session and removed when the session closes.
 */
describe('session tool layer isolation', () => {
  it('keeps session-registered tools private and disposes them on close', async () => {
    let n = 0;
    const { plugins } = testProfile({ model: new FakeModel([say('ok')]) });
    const kernel = await createKernel({
      plugins,
      provideSessionServices: (scope) => {
        n += 1;
        const name = `session_tool_${n}`;
        const tool: ToolDefinition = {
          name,
          description: 'session-only',
          input: { type: 'object', properties: {} },
          annotations: { readOnly: true },
          execute: async () => ({ status: 'ok', output: name }),
        };
        scope.get('tools').register(tool);
      },
    });
    kernels.push(kernel);

    const a = await kernel.sessions.create({ cwd: '/w' });
    const b = await kernel.sessions.create({ cwd: '/w' });

    expect(a.scope.get('tools').get('session_tool_1')?.name).toBe('session_tool_1');
    expect(b.scope.get('tools').get('session_tool_2')?.name).toBe('session_tool_2');

    // Each session sees only its own session tool, never the other's.
    expect(a.scope.get('tools').get('session_tool_2')).toBeUndefined();
    expect(b.scope.get('tools').get('session_tool_1')).toBeUndefined();
    // The shared profile/root table is untouched.
    expect(kernel.profile.get('tools').get('session_tool_1')).toBeUndefined();
    expect(kernel.profile.get('tools').get('session_tool_2')).toBeUndefined();

    await kernel.sessions.close(a.id, 'test', 'done');

    // Closing A disposes its layer; B is unaffected.
    expect(b.scope.get('tools').get('session_tool_2')?.name).toBe('session_tool_2');
    expect(b.scope.get('tools').list().some((tool) => tool.name === 'session_tool_1')).toBe(false);
  });
});
