import { mkdtemp, writeFile } from 'node:fs/promises';
import { contextDefault } from '@unagent/plugin-context-default';
import { loopDefault } from '@unagent/plugin-loop-default';
import { promptDefault } from '@unagent/plugin-prompt-default';
import { workspaceLocal } from '@unagent/plugin-workspace-local';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadProfileFile } from '@unagent/daemon';
import { createKernel, type Kernel } from '@unagent/kernel';
import { FakeModel, MemorySessionStore, allowAll, callTool, eventsOfType, say, servicePlugin } from '@unagent/testkit';
import { afterEach, describe, expect, it } from 'vitest';

let kernel: Kernel | undefined;
afterEach(async () => {
  await kernel?.dispose();
  kernel = undefined;
});

/** A complete third-party tool plugin: one file, no imports from this repository. */
const WORD_COUNT_PLUGIN = `
export default {
  name: 'word-count',
  inject: ['tools'],
  resolveConfig: () => undefined,
  apply(ctx) {
    ctx.effect(() => ctx.get('tools').register({
      name: 'word_count',
      description: 'Count words in a workspace file.',
      input: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false },
      annotations: { readOnly: true },
      async execute(input, exec) {
        const text = await exec.fs.readText(input.path);
        return { status: 'ok', output: text.split(/\\s+/).filter(Boolean).length };
      },
    }));
  },
};
`;

describe('acceptance: extension (script 4)', () => {
  it('adds a tool with one new file and one profile line, without touching the kernel', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'unagent-ext-'));
    await writeFile(join(dir, 'word-count.mjs'), WORD_COUNT_PLUGIN);
    await writeFile(join(dir, 'notes.txt'), 'one two three four');
    await writeFile(join(dir, 'profile.json'), JSON.stringify({
      plugins: [{ use: 'validator-ajv' }, { use: 'tools-fs' }, { use: './word-count.mjs' }],
    }));
    const model = new FakeModel([callTool('word_count', { path: 'notes.txt' }, 'c1'), say('4 words')]);
    kernel = await createKernel({
      plugins: [
        { plugin: loopDefault },
      { plugin: contextDefault },
      { plugin: workspaceLocal },
      { plugin: promptDefault },
      servicePlugin('model', model),
        servicePlugin('store', new MemorySessionStore()),
        servicePlugin('approver', { request: allowAll }),
        ...(await loadProfileFile(join(dir, 'profile.json'))),
      ],
    });
    const session = await kernel.sessions.create({ cwd: dir });
    await session.submit('count the words in notes.txt', 'test');
    await session.whenIdle();
    expect(model.requests[0]?.tools.map((tool) => tool.name)).toEqual(['read_file', 'write_file', 'edit_file', 'list_dir', 'glob', 'grep', 'word_count']);
    expect(eventsOfType(session.log.events, 'tool/result')[0]?.result).toEqual({ status: 'ok', output: 4 });
  });

  it('rejects a profile entry whose module is not a plugin', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'unagent-ext-'));
    await writeFile(join(dir, 'bad.mjs'), 'export default { name: "bad" };');
    await writeFile(join(dir, 'profile.json'), JSON.stringify({ plugins: [{ use: './bad.mjs' }] }));
    await expect(loadProfileFile(join(dir, 'profile.json'))).rejects.toThrow(/must default-export a plugin/);
  });
});
