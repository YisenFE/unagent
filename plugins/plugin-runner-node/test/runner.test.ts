import { existsSync } from 'node:fs';
import type { ModelCallResult, TurnHandle, TurnId } from '@unagent/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import { createNodeRunner } from '../src/index.ts';
import type { RunningPlugin } from '@unagent/contracts';

const sandboxed = process.platform === 'darwin' && existsSync('/usr/bin/sandbox-exec');
const opened: RunningPlugin[] = [];
afterEach(async () => {
  for (const plugin of opened.splice(0)) await plugin.close();
});

const runner = createNodeRunner({ memoryMb: 64, startTimeoutMs: 5_000, callTimeoutMs: 2_000 });
const start = async (source: string, kind: 'tool' | 'loop' = 'tool') => {
  const plugin = await runner.start(source, kind, 'test');
  opened.push(plugin);
  return plugin;
};
const signal = new AbortController().signal;

const PROBE = `
import { readFileSync, writeFileSync } from 'node:fs';
const attempt = (run) => { try { run(); return 'allowed'; } catch (error) { return error.code ?? String(error); } };
export default { tools: [{
  name: 'probe', description: 'Tries what it should not be able to do.', input: { type: 'object' }, readOnly: true,
  async execute() {
    let net;
    try { await fetch('https://example.com'); net = 'allowed'; } catch (error) { net = 'blocked'; }
    return {
      read: attempt(() => readFileSync('/etc/hosts')),
      write: attempt(() => writeFileSync('/tmp/unagent-runner-probe', 'x')),
      // macOS adds __CF_USER_TEXT_ENCODING to every process; nothing from the daemon's environment may arrive.
      env: Object.keys(process.env).filter((key) => key !== 'NODE_OPTIONS' && key !== '__CF_USER_TEXT_ENCODING'),
      net,
    };
  },
}] };`;

describe.skipIf(!sandboxed)('plugin-runner-node', () => {
  it('runs a tool and returns its result', async () => {
    const plugin = await start(`export default { tools: [{ name: 'add', description: 'Adds.', input: { type: 'object' }, execute: async ({ a, b }) => a + b }] };`);
    expect(plugin.tools).toEqual([{ name: 'add', description: 'Adds.', input: { type: 'object' }, readOnly: false }]);
    expect(await plugin.callTool('add', { a: 2, b: 3 }, signal)).toEqual({ status: 'ok', output: 5 });
  });

  it('gives the plugin no files, network or environment', async () => {
    const plugin = await start(PROBE);
    const result = await plugin.callTool('probe', {}, signal);
    expect(result).toEqual({ status: 'ok', output: { read: 'ERR_ACCESS_DENIED', write: 'ERR_ACCESS_DENIED', env: [], net: 'blocked' } });
    expect(existsSync('/tmp/unagent-runner-probe')).toBe(false);
  });

  it('refuses a source that does not load or has the wrong shape', async () => {
    await expect(start('export default 1;')).rejects.toThrow(/tool plugin must default-export/);
    await expect(start('this is not javascript')).rejects.toThrow(/does not load/);
    await expect(start('export default { tools: [] };', 'loop')).rejects.toThrow(/loop plugin must default-export/);
  });

  it('fails a call that runs too long and one whose process died', async () => {
    const plugin = await start(`export default { tools: [
      { name: 'spin', description: 'x', input: { type: 'object' }, execute: () => new Promise(() => {}) },
      { name: 'die', description: 'x', input: { type: 'object' }, execute: () => process.exit(3) },
    ] };`);
    expect(await plugin.callTool('spin', {}, signal)).toMatchObject({ status: 'error', message: expect.stringContaining('longer than') });
    expect(await plugin.callTool('die', {}, signal)).toMatchObject({ status: 'error', message: expect.stringContaining('stopped') });
    expect(await plugin.callTool('spin', {}, signal)).toMatchObject({ status: 'error', message: expect.stringContaining('stopped') });
  });

  it('runs a loop through the turn handle it is given', async () => {
    const plugin = await start(`export default { async runTurn(turn) {
      const first = await turn.callModel();
      if (first.kind !== 'message') return { status: 'failed', error: first.kind };
      for (const call of first.message.toolCalls) await turn.runTool(call.id);
      return { status: 'completed' };
    } };`, 'loop');
    const ran: string[] = [];
    const handle: TurnHandle = {
      turnId: 't1' as TurnId,
      signal,
      history: async () => [],
      callModel: async (): Promise<ModelCallResult> => ({ kind: 'message', step: 0, message: { text: '', toolCalls: [{ id: 'c1', name: 'echo', args: {} }] } as never }),
      runTool: async (callId) => {
        ran.push(callId);
        return { status: 'ok', output: null };
      },
    };
    expect(await plugin.runTurn(handle)).toEqual({ status: 'completed' });
    expect(ran).toEqual(['c1']);
  });

  it('forwards the per-session maxSteps field to the child turn handle', async () => {
    const plugin = await start(`export default { async runTurn(turn) {
      return { status: 'failed', error: 'maxSteps=' + String(turn.maxSteps) };
    } };`, 'loop');
    const base = {
      turnId: 't' as TurnId,
      signal,
      history: async () => [],
      callModel: async (): Promise<ModelCallResult> => ({ kind: 'interrupted', step: 0 }),
      runTool: async () => ({ status: 'ok' as const, output: null }),
    };
    const cases: Array<{ maxSteps?: number | null; expected: string }> = [
      { maxSteps: 2, expected: 'maxSteps=2' },
      { maxSteps: null, expected: 'maxSteps=null' },
      { expected: 'maxSteps=undefined' },
    ];
    for (const item of cases) {
      const handle: TurnHandle = { ...base, ...(item.maxSteps === undefined ? {} : { maxSteps: item.maxSteps }) };
      await expect(plugin.runTurn(handle)).resolves.toMatchObject({ status: 'failed', error: item.expected });
    }
  });
});
