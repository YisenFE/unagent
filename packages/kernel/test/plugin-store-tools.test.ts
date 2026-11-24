import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ApprovalRequest } from '@unagent/contracts';
import { LocalPluginStore } from '@unagent/plugin-plugin-store-local';
import { FakeModel, callTool, eventsOfType, say, servicePlugin, testProfile } from '@unagent/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { createKernel, type Kernel } from '../src/index.ts';

const kernels: Kernel[] = [];
afterEach(async () => {
  for (const kernel of kernels.splice(0)) await kernel.dispose();
});

const SOURCE = "import { EOL } from 'node:os';\nexport default { tools: [] };\n";
const SPEC = { name: 'word-count', kind: 'tool', description: 'Counts words in a text.', whenToUse: 'When asked how long a text is.', source: SOURCE };

const boot = async (model: FakeModel, decide: (request: ApprovalRequest) => 'allow' | 'deny' = () => 'allow', withStore = true) => {
  const store = new LocalPluginStore(await mkdtemp(join(tmpdir(), 'unagent-store-tools-')));
  const asked: ApprovalRequest[] = [];
  const { plugins } = testProfile({ model, approver: async (request) => {
    asked.push(request);
    return { decision: decide(request), scope: 'once', by: 'test' };
  } });
  const kernel = await createKernel({ plugins: withStore ? [...plugins, servicePlugin('pluginStore', store)] : plugins });
  kernels.push(kernel);
  return { kernel, store, asked };
};

const run = async (kernel: Kernel) => {
  const session = await kernel.sessions.create({ cwd: '/w' });
  await session.submit('go', 'test');
  await session.whenIdle();
  return session;
};

describe('plugin store tools', () => {
  it('are offered only when the profile has a plugin store', async () => {
    const model = new FakeModel([say('a')]);
    await run((await boot(model, undefined, false)).kernel);
    expect(model.requests[0]?.tools.map((tool) => tool.name)).toEqual([]);
    const withStore = new FakeModel([say('b')]);
    await run((await boot(withStore)).kernel);
    expect(withStore.requests[0]?.tools.map((tool) => tool.name)).toEqual(['plugin_search', 'plugin_save']);
  });

  it('saves after approval that shows the full source, then finds it by words', async () => {
    const model = new FakeModel([
      callTool('plugin_save', SPEC, 'c1'),
      callTool('plugin_search', { query: 'how LONG' }, 'c2'),
      callTool('plugin_search', { query: 'images' }, 'c3'),
      say('done'),
    ]);
    const { kernel, store, asked } = await boot(model);
    const session = await run(kernel);
    const [saved, found, none] = eventsOfType(session.log.events, 'tool/result').map((event) => event.result);
    expect(saved).toMatchObject({ status: 'ok', output: { name: 'word-count', version: 1, createdBy: { sessionId: session.id, agent: 'main' } } });
    expect(found).toMatchObject({ status: 'ok', output: [{ name: 'word-count', version: 1 }] });
    expect(none).toEqual({ status: 'ok', output: [] });
    // Searching is low risk (approvers allow read-only tools); saving is high, with the full source in the request.
    expect(asked.map((request) => `${request.toolName} ${request.risk}`)).toEqual(['plugin_save high', 'plugin_search low', 'plugin_search low']);
    expect(asked[0]?.args).toMatchObject({ source: SOURCE });
    expect(await store.list()).toHaveLength(1);
  });

  it('writes nothing when saving is denied, and returns the store\'s reason for a refused source', async () => {
    const model = new FakeModel([
      callTool('plugin_save', SPEC, 'c1'),
      callTool('plugin_save', { ...SPEC, source: "import x from 'lodash'; export default x;" }, 'c2'),
      say('done'),
    ]);
    const { kernel, store } = await boot(model, (request) => ((request.args as { source?: string }).source === SOURCE ? 'deny' : 'allow'));
    const session = await run(kernel);
    const [denied, refused] = eventsOfType(session.log.events, 'tool/result').map((event) => event.result);
    expect(denied).toMatchObject({ status: 'error', code: 'denied' });
    expect(refused).toMatchObject({ status: 'error', message: expect.stringContaining('only node: built-ins') });
    expect(await store.list({ all: true })).toEqual([]);
  });
});
