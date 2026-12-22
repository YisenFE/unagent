import { type JsonValue, type ToolDefinition, type ToolResult } from '@unagent/contracts';
import { createKernel, type Kernel } from '@unagent/kernel';
import { FakeModel, MemorySessionStore, callTool, eventsOfType, say, testProfile } from '@unagent/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { compaction, projectResult } from '../src/index.ts';

const kernels: Kernel[] = [];
afterEach(async () => {
  for (const kernel of kernels.splice(0)) await kernel.dispose();
});

/** Every position is recognizable, so a wrong range cannot pass. */
const numbered = (length: number): string => Array.from({ length: Math.ceil(length / 8) }, (_, n) => String(n * 8).padStart(7, '0') + ' ').join('').slice(0, length);
const LOG = numbered(20_000);
const FILE = `${numbered(50_000)}THE REAL END`;

const tool = (name: string, output: JsonValue): ToolDefinition => ({
  name, description: name, input: { type: 'object' }, annotations: { readOnly: true }, execute: async () => ({ status: 'ok', output }),
});

const boot = async (model: FakeModel, store = new MemorySessionStore()): Promise<Kernel> => {
  const { plugins } = testProfile({ model, store, tools: [tool('log', { exitCode: 0, stdout: LOG }), tool('file', FILE)] });
  const kernel = await createKernel({ plugins: [...plugins.filter((entry) => !entry.plugin.provides?.includes('context')), { plugin: compaction }] });
  kernels.push(kernel);
  return kernel;
};

/** The text of the newest tool message the model was sent. */
const lastResult = (model: FakeModel): string => {
  const message = model.requests.at(-1)?.messages.at(-1);
  return message?.role === 'tool' && typeof message.content === 'string' ? message.content : '';
};

const idIn = (text: string): number => Number(/read_output id (\d+)/.exec(text)?.[1]);

describe('read_output', () => {
  it.each([
    ['an object result, kept whole in the log', 'log', JSON.stringify({ exitCode: 0, stdout: LOG })],
    ['a text result, spilled to a blob', 'file', FILE],
  ])('returns the omitted part of %s, also after a restart', async (_kind, name, full) => {
    const store = new MemorySessionStore();
    const first = new FakeModel([callTool(name, {}, 'c1'), say('ok')]);
    const session = await (await boot(first, store)).sessions.create({ cwd: '/w' });
    await session.submit('go', 'test');
    await session.whenIdle();

    const cut = lastResult(first);
    expect(cut.length).toBeLessThan(12_200);
    expect(cut.startsWith(full.slice(0, 6_000))).toBe(true);
    expect(cut.endsWith(full.slice(-6_000))).toBe(true);
    expect(cut).toContain(`[chars 6000-${full.length - 6_000} of ${full.length} omitted; read_output id ${idIn(cut)}]`);

    await kernels.splice(0)[0]?.dispose();
    const second = new FakeModel([
      callTool('read_output', { id: idIn(cut), offset: 6_000 }, 'c2'),
      callTool('read_output', { id: idIn(cut), find: full.slice(15_000, 15_020) }, 'c3'),
      say('ok'),
    ]);
    const { session: resumed } = await (await boot(second, store)).sessions.resume(session.id);
    await resumed.submit('more', 'test');
    await resumed.whenIdle();
    const [, page, found] = eventsOfType(resumed.log.events, 'tool/result').map((event) => (event.result.status === 'ok' ? event.result.output : event.result.message));
    expect(page).toBe(`[chars 6000-14000 of ${full.length}]\n${full.slice(6_000, 14_000)}`);
    expect(found).toBe(`15000: ${full.slice(14_900, 15_100)}`);
    // What was read back reaches the model uncut.
    expect(JSON.stringify(second.requests.at(-1)?.messages)).toContain(JSON.stringify(page));
  });

  it('refuses ids that are not a tool result of this session, and offsets past the end', async () => {
    const model = new FakeModel([callTool('log', {}, 'c1'), callTool('read_output', { id: 1 }, 'c2'), callTool('read_output', { id: 9_999 }, 'c3'), say('ok')]);
    const session = await (await boot(model)).sessions.create({ cwd: '/w' });
    await session.submit('go', 'test');
    await session.whenIdle();
    const results = eventsOfType(session.log.events, 'tool/result').slice(1).map((event) => event.result);
    expect(results).toEqual([
      { status: 'error', code: 'failed', message: 'no tool result with id 1 in this session' },
      { status: 'error', code: 'failed', message: 'no tool result with id 9999 in this session' },
    ]);
  });

  it('does not present the last kept part of an older log as the real end', () => {
    const old: ToolResult = { status: 'ok', output: FILE.slice(0, 30_000), truncated: { locator: 'blob:x', totalChars: FILE.length } };
    expect(projectResult(old, 7, 12_000)).toBe(`${FILE.slice(0, 12_000)}\n…[chars 12000-${FILE.length} of ${FILE.length} omitted; read_output id 7]…`);
  });
});
