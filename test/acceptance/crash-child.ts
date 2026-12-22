/**
 * Child process for crash-recovery.test.ts. Runs a session on a JSONL store,
 * prints one JSON line when it reaches the requested crash point, then waits
 * to be killed with SIGKILL.
 *   node crash-child.ts <dir> <A|B|C|D|E>
 */
import { createKernel } from '@unagent/kernel';
import { contextDefault } from '@unagent/plugin-context-default';
import { loopDefault } from '@unagent/plugin-loop-default';
import { promptDefault } from '@unagent/plugin-prompt-default';
import { workspaceLocal } from '@unagent/plugin-workspace-local';
import { storeJsonl } from '@unagent/plugin-store-jsonl';
import { FakeModel, allowAll, blockingTool, callTool, echoTool, hang, say, servicePlugin, toolsPlugin, acceptAllValidator } from '@unagent/testkit';

const [dir, point] = process.argv.slice(2);
if (dir === undefined || !['A', 'B', 'C', 'D', 'E'].includes(point ?? '')) {
  console.error('usage: crash-child.ts <dir> <A|B|C|D|E>');
  process.exit(2);
}

const block = blockingTool();
const scripts = {
  A: [hang([{ type: 'text.delta', text: 'streaming...' }])],
  B: [callTool('echo', { text: 'x' }, 'cB')],
  C: [callTool('block', {}, 'cC')],
  D: [callTool('echo', { text: 'x' }, 'cD'), say('done')],
  E: [say('the answer that survives an immediate kill')],
} as const;
const model = new FakeModel([...scripts[point as keyof typeof scripts]]);
const neverAnswer = { request: () => new Promise<never>(() => undefined) };

const kernel = await createKernel({
  plugins: [
    { plugin: storeJsonl, config: { dir } },
    { plugin: loopDefault },
      { plugin: contextDefault },
      { plugin: workspaceLocal },
      { plugin: promptDefault },
      servicePlugin('model', model),
    servicePlugin('validator', acceptAllValidator),
    servicePlugin('approver', point === 'B' ? neverAnswer : { request: allowAll }),
    toolsPlugin([echoTool, block]),
  ],
});
const session = await kernel.sessions.create({ cwd: process.cwd() });
const ready = (): void => void process.stdout.write(`${JSON.stringify({ sessionId: session.id, point })}\n`);

// Flush first so the test sees a fixed on-disk state; the doc table also covers the unflushed case.
if (point === 'A') void model.hanging().then(() => session.log.flush()).then(ready);
if (point === 'B') session.log.subscribe((event) => void (event.type === 'approval/requested' && session.log.flush().then(ready)));
// tool/started is durable, so the tool body runs only after it is fsynced.
if (point === 'C') void block.started.then(ready);
if (point === 'E') {
  ready();
  // The regression under test: the notification must be emitted only after
  // turn/completed and the preceding answer are in the fsynced batch.
  session.log.subscribe((event) => {
    if (event.type === 'turn/completed') process.kill(process.pid, 'SIGKILL');
  });
}
await session.submit('hello', 'test');
if (point === 'D') {
  await session.whenIdle();
  await session.log.flush();
  ready();
}
setInterval(() => undefined, 60_000);
