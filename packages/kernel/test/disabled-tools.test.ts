import type { ToolDefinition, Workspace } from '@unagent/contracts';
import { multiagentDefault } from '@unagent/plugin-multiagent-default';
import { FakeModel, allowAll, callTool, echoTool, eventsOfType, say, servicePlugin, testProfile } from '@unagent/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { createKernel, type AgentCatalog, type Kernel } from '../src/index.ts';

let kernel: Kernel | undefined;
afterEach(async () => {
  await kernel?.dispose();
  kernel = undefined;
});

/** Resolves every path to itself, so children can be opened; nothing touches the disk. */
const workspace = servicePlugin('workspace', {
  contract: 'workspace@1',
  open: async (cwd): Promise<Workspace> => ({
    root: cwd,
    fs: { resolve: async (path) => (path === '.' ? cwd : path), readText: async () => '', writeText: async () => undefined, glob: async () => [] },
    shell: { exec: async () => ({ exitCode: 0, stdout: '', stderr: '', timedOut: false }) },
  }),
}, 'test-workspace-paths');

const secretTool: ToolDefinition = { ...echoTool, name: 'secret' };
const toolNames = (model: FakeModel, index = 0): string[] => (model.requests[index]?.tools ?? []).map((tool) => tool.name);

const boot = async (model: FakeModel, child: FakeModel): Promise<Kernel> => {
  const catalog: AgentCatalog = { models: [{ name: 'cheap', description: 'cheap model', plugin: servicePlugin('model', child, 'cheap-model') }] };
  const { plugins } = testProfile({ model, tools: [echoTool, secretTool], approver: allowAll });
  kernel = await createKernel({
    plugins: [...plugins.filter((entry) => entry.plugin.name !== 'test-workspace'), workspace, { plugin: multiagentDefault }],
    subagents: catalog,
    session: () => ({ disabledTools: ['secret', 'channel_open'] }),
  });
  return kernel;
};

describe('tools disabled by the session config', () => {
  it('are missing from the request, refused when called anyway, and join the ephemeral host list', async () => {
    const model = new FakeModel([callTool('secret', { text: 'x' }, 'c1'), say('done')]);
    const k = await boot(model, new FakeModel());
    const session = await k.sessions.create({ cwd: '/w', host: { disabledTools: ['task_add'] } });
    await session.submit('go', 'test');
    await session.whenIdle();

    expect(toolNames(model)).toEqual(expect.arrayContaining(['echo', 'channel_post']));
    for (const name of ['secret', 'channel_open', 'task_add']) expect(toolNames(model)).not.toContain(name);
    expect(eventsOfType(session.log.events, 'tool/started')).toEqual([]);
    expect(eventsOfType(session.log.events, 'tool/result')[0]?.result.status).toBe('error');
    // Only the setting is logged; host options are not persisted.
    expect(eventsOfType(session.log.events, 'session/created')[0]?.runtimeConfig?.disabledTools).toEqual(['secret', 'channel_open']);
  });

  it.each([
    ['the settings', 'secret', undefined],
    ['the host', 'echo', { disabledTools: ['echo'] }],
  ])('stay disabled for the agents a session starts, when they come from %s', async (_source, name, host) => {
    const start = (agent: string, extra: object) => callTool('start_agent', { task: 'x', name: agent, profile: { model: 'cheap' }, ...extra }, agent);
    const model = new FakeModel([start('w1', {}), start('w2', { tools: [name] }), say('done')]);
    const child = new FakeModel([say('ok')]);
    const session = await (await boot(model, child)).sessions.create({ cwd: '/w', ...(host === undefined ? {} : { host }) });
    await session.submit('go', 'test');
    await session.whenIdle();

    expect(toolNames(child)).toContain('channel_post');
    expect(toolNames(child)).not.toContain(name);
    const results = eventsOfType(session.log.events, 'tool/result').map((event) => event.result);
    expect(results.map((result) => result.status)).toEqual(['ok', 'error']);
    expect(JSON.stringify(results[1])).toContain(`does not give these tools: ${name}`);
  });
});
