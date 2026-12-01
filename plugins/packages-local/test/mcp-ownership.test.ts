import { deepStrictEqual, strictEqual } from 'node:assert/strict';
import type { JsonValue, McpHub, McpServerInfo, McpServerSpec, MenuView, PluginDefinition } from '@unagent/contracts';
import { definePlugin } from '@unagent/contracts';
import { createKernel, localPrincipal } from '@unagent/kernel';
import { FakeModel, testProfile } from '@unagent/testkit';
import { describe, expect, it } from 'vitest';
import { packagesLocal } from '../src/index.ts';
import { fixture } from './fixture.ts';

const me = localPrincipal('test');
const menuOf = (result: { actions: { type: string }[] }): MenuView => (result.actions[0] as unknown as { menu: MenuView }).menu;

interface RecordingHub {
  plugin: PluginDefinition<unknown>;
  /** One entry per setServers call, in order. */
  calls: { owner: string; names: string[] }[];
  /** Servers another owner holds, as the settings-owned ones would appear. */
  foreign: McpServerInfo[];
  owners: Map<string, McpServerSpec[]>;
}

/** A hub that records who declares what, instead of connecting anywhere. */
const recordingHub = (): RecordingHub => {
  const calls: { owner: string; names: string[] }[] = [];
  const owners = new Map<string, McpServerSpec[]>();
  const state: RecordingHub = { plugin: undefined as never, calls, foreign: [], owners };
  const hub: McpHub = {
    contract: 'mcp@1',
    setServers: async (owner, specs) => {
      calls.push({ owner, names: specs.map((spec) => spec.name) });
      if (specs.length === 0) owners.delete(owner);
      else owners.set(owner, specs);
    },
    servers: () => [
      ...state.foreign,
      ...[...owners].flatMap(([owner, specs]) => specs.map((spec): McpServerInfo => ({
        name: spec.name, owner, type: spec.config.type, target: spec.name, status: 'connected', tools: [],
      }))),
    ],
    call: async (_name, _tool, _args: JsonValue) => ({ status: 'ok', output: null }),
    login: async () => ({ url: 'https://example.test/login', done: Promise.resolve() }),
    logout: async () => undefined,
    reconnect: async () => undefined,
    onChange: () => () => undefined,
    close: async () => undefined,
  };
  state.plugin = definePlugin({
    name: 'fake-mcp', provides: ['mcp'], resolveConfig: () => ({}),
    apply(ctx) { ctx.provide('mcp', hub); },
  });
  return state;
};

const start = async () => {
  const { home, market } = await fixture();
  const recorder = recordingHub();
  const { plugins } = testProfile({ model: new FakeModel([]) });
  const kernel = await createKernel({ plugins: [{ plugin: recorder.plugin }, ...plugins, { plugin: packagesLocal, config: { home } }] });
  const session = await kernel.sessions.create({ cwd: '/w' });
  const run = (args: string) => kernel.bus.runCommand(me, session.id, 'plugin', args);
  await run(`marketplace add ${market}`);
  return { kernel, recorder, run };
};

describe('a package\'s .mcp.json through the kernel', () => {
  it('hands its servers to the hub under the package as owner, and takes them back when disabled', async () => {
    const { kernel, recorder, run } = await start();

    await run('install notes@test-market');
    const owner = 'package:notes@test-market';
    deepStrictEqual(recorder.calls.filter((call) => call.owner === owner).at(-1)?.names, ['notes-mcp', 'notes-http']);
    strictEqual(recorder.owners.get(owner)?.[0]?.config.type, 'stdio');

    await run('disable notes@test-market');
    deepStrictEqual(recorder.calls.filter((call) => call.owner === owner).at(-1)?.names, []);

    await run('enable notes@test-market');
    deepStrictEqual(recorder.calls.filter((call) => call.owner === owner).at(-1)?.names, ['notes-mcp', 'notes-http']);
    await kernel.dispose();
  });

  it('shows the servers it adds, and says why the others did not load', async () => {
    const { kernel, run } = await start();
    const lines = menuOf(await run('details notes@test-market')).lines ?? [];
    expect(lines).toContain('• mcp notes-mcp — local: npx');
    expect(lines).toContain('• mcp notes-http — remote: https://example.test/mcp');
    expect(lines.some((line) => line.startsWith('• mcp needs-token not loaded — ') && line.includes('${VAR}'))).toBe(true);
    await kernel.dispose();
  });

  it('keeps the package\'s other servers when a name is already declared by someone else', async () => {
    const { kernel, recorder, run } = await start();
    await run('install notes@test-market');
    // The settings file declares a server with the same name; a change to the package set re-syncs.
    recorder.foreign = [{ name: 'notes-mcp', owner: 'settings', type: 'stdio', target: 'npx', status: 'connected', tools: [] }];
    await run('disable notes@test-market');
    await run('enable notes@test-market');

    const owner = 'package:notes@test-market';
    deepStrictEqual(recorder.owners.get(owner)?.map((spec) => spec.name), ['notes-http'], 'the name another owner holds is skipped, the rest still load');
    await kernel.dispose();
  });
});
