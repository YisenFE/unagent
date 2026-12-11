import { definePlugin, type MultiagentProvider } from '@unagent/contracts';
import { FakeModel, say, testProfile } from '@unagent/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { createKernel, prepareCatalog, Scope, type Kernel } from '../src/index.ts';

const kernels: Kernel[] = [];
afterEach(async () => {
  for (const kernel of kernels.splice(0)) await kernel.dispose();
});

const catalogTool = (presets: string[]) => ({
  name: 'start_agent',
  description: 'start',
  input: { type: 'object', properties: { preset: { type: 'string', enum: presets } } },
  annotations: { readOnly: false as const },
  execute: async () => ({ status: 'ok' as const, output: 'started' }),
});
const teamTool = {
  name: 'team_ping',
  description: 'team',
  input: { type: 'object', properties: {} },
  annotations: { readOnly: true as const },
  execute: async () => ({ status: 'ok' as const, output: 'pong' }),
};

const splitProvider = (): MultiagentProvider => ({
  contract: 'multiagent@1',
  tools: (view) => [catalogTool(view.presets.map((p) => p.name)), teamTool],
  catalogTools: (view) => [catalogTool(view.presets.map((p) => p.name))],
  teamTools: () => [teamTool],
});

describe('per-session subagent catalog', () => {
  it('registers catalog tools from each session view and keeps them out of the root table', async () => {
    const reviewer = await prepareCatalog(new Scope('p'), {
      presets: [{ name: 'reviewer', description: 'reviews' }],
    });
    const implementer = await prepareCatalog(new Scope('p'), {
      presets: [{ name: 'implementer', description: 'implements' }],
    });
    let current = reviewer;

    const { plugins } = testProfile({ model: new FakeModel([say('ok')]) });
    const multiagent = {
      plugin: definePlugin({
        name: 'fake-multiagent',
        provides: ['multiagent'],
        resolveConfig: () => undefined,
        apply: (ctx) => ctx.provide('multiagent', splitProvider()),
      }),
    };
    const kernel = await createKernel({
      plugins: [...plugins, multiagent as never],
      resolveSessionCatalog: () => current,
    });
    kernels.push(kernel);

    const a = await kernel.sessions.create({ cwd: '/w' });
    const schemaA = a.scope.get('tools').get('start_agent')?.input as { properties?: { preset?: { enum?: string[] } } };
    expect(schemaA.properties?.preset?.enum).toEqual(['reviewer']);
    // Catalog tool is session-scoped, not on the shared profile table.
    expect(kernel.profile.get('tools').get('start_agent')).toBeUndefined();
    expect(kernel.profile.get('tools').get('team_ping')).toBeDefined();

    current = implementer;
    const b = await kernel.sessions.create({ cwd: '/w' });
    const schemaB = b.scope.get('tools').get('start_agent')?.input as { properties?: { preset?: { enum?: string[] } } };
    expect(schemaB.properties?.preset?.enum).toEqual(['implementer']);
    // Session A keeps its own view/schema.
    const schemaAAgain = a.scope.get('tools').get('start_agent')?.input as { properties?: { preset?: { enum?: string[] } } };
    expect(schemaAAgain.properties?.preset?.enum).toEqual(['reviewer']);
    expect(a.catalog.view.presets[0]?.name).toBe('reviewer');
    expect(b.catalog.view.presets[0]?.name).toBe('implementer');
  });
});
