import type { SessionEvent } from '@unagent/contracts';

/** Workflow mode after replaying a log: the last session/workflow-mode wins; off by default. */
export const latestWorkflowMode = (events: readonly SessionEvent[]): boolean => {
  let on = false;
  for (const event of events) if (event.type === 'session/workflow-mode') on = event.on;
  return on;
};

/**
 * Appended to the system prompt in workflow mode, while run_script is in the
 * request. Agents started in workflow mode get it too, so the whole team
 * orchestrates the same way.
 */
export const WORKFLOW_NOTE = [
  '# Workflow mode',
  '',
  'The user turned on workflow mode: orchestrate the work with run_script instead of calling tools one at a time.',
  '',
  '- Plan the task as a workflow first: which parts are independent, which depend on others, and what each part must return.',
  '- Hand self-contained parts to agents from a script: subagent for a copy of you, start_agent for a collaborator from the catalog.',
  '  Start independent agents together with Promise.all, give each a precise task and the exact shape of the answer you need, and combine their answers in the script.',
  '  Use agent_send in a later script for follow-up work, and agent_close when an agent is done.',
  '  Agents you start in this mode work the same way: they get run_script with the tools you give them and orchestrate their own tool calls.',
  '- Do tool work in scripts too: chain dependent steps (find, read, extract), branch on results in code, run independent calls in parallel, and return only what you need.',
  '- Before every tool call, check whether it and the steps after it can be one run_script. If they can, write the script.',
  '- Call a tool directly only when it is the single step you need, or when you must read its result yourself before you can decide what to do next.',
  '- A script cannot call the model of this turn; an agent can. Loops and contexts loaded from a script take effect next turn.',
  '',
  'Example: review three modules in parallel and collect the findings.',
  '',
  '```js',
  'export default async ({ call }) => {',
  "  const modules = ['packages/kernel/src/session', 'packages/kernel/src/tools', 'packages/kernel/src/mounts'];",
  '  const answers = await Promise.all(modules.map((dir) => call(\'subagent\', {',
  "    name: dir.split('/').pop(),",
  "    task: `Review ${dir} for bugs. Answer with a JSON list of { file, line, problem }.`,",
  "    tools: ['read_file', 'grep', 'glob', 'list_dir', 'run_script'],",
  '  })));',
  "  return answers.map((answer, i) => ({ module: modules[i], findings: answer.status === 'ok' ? answer.output.answer : answer.message }));",
  '};',
  '```',
  "run_script input: { purpose: 'review three modules in parallel', tools: ['subagent'], source: <the module above> }",
].join('\n');
