import { mkdtemp, writeFile } from 'node:fs/promises';
import { contextDefault } from '@unagent/plugin-context-default';
import { loopDefault } from '@unagent/plugin-loop-default';
import { promptDefault } from '@unagent/plugin-prompt-default';
import { workspaceLocal } from '@unagent/plugin-workspace-local';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PluginEntry } from '@unagent/contracts';
import { createKernel, type Kernel } from '@unagent/kernel';
import { toolsFs } from '@unagent/plugin-tools-fs';
import { toolsShell } from '@unagent/plugin-tools-shell';
import { validatorAjv } from '@unagent/plugin-validator-ajv';
import { MemorySessionStore, servicePlugin, type ApprovalScript, type FakeModel } from '@unagent/testkit';

/** A tiny project with a typo that makes its test fail. */
export const createProject = async (): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), 'unagent-project-'));
  await writeFile(join(dir, 'greet.js'), "export const greet = (name) => `Helo, ${name}!`;\n");
  await writeFile(
    join(dir, 'greet.test.js'),
    "import assert from 'node:assert/strict';\nimport { greet } from './greet.js';\nassert.equal(greet('Ada'), 'Hello, Ada!');\nconsole.log('ok');\n",
  );
  await writeFile(join(dir, 'package.json'), '{"type":"module"}\n');
  return dir;
};

/** Kernel with the real tool, validator and workspace stack; only the model and approver are scripted. */
export const createRealKernel = async (model: FakeModel, approver: ApprovalScript, extra: PluginEntry[] = []): Promise<{ kernel: Kernel; store: MemorySessionStore }> => {
  const store = new MemorySessionStore();
  const kernel = await createKernel({
    plugins: [
      { plugin: loopDefault },
      { plugin: contextDefault },
      { plugin: workspaceLocal },
      { plugin: promptDefault },
      servicePlugin('model', model),
      servicePlugin('store', store),
      servicePlugin('approver', { request: approver }),
      { plugin: validatorAjv },
      { plugin: toolsFs },
      { plugin: toolsShell },
      ...extra,
    ],
  });
  return { kernel, store };
};
