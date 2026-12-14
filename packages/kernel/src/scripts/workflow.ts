import { MAX_AGENT_DEPTH } from '@unagent/contracts';
import type { SessionEvent } from '@unagent/contracts';

/** A turn works in workflow mode when any input it takes asked for it. */
export const isWorkflowTurn = (events: readonly SessionEvent[], inputIds: readonly string[]): boolean => {
  const ids = new Set(inputIds);
  return events.some((event) => event.type === 'input/accepted' && ids.has(event.inputId) && event.mode === 'workflow');
};

/**
 * Appended to the system prompt in workflow mode, while run_script is in the
 * request. Agents started in workflow mode get it too, so the whole team
 * orchestrates the same way.
 *
 * `collaborators` controls whether `start_agent` (a catalog-composed agent) is
 * mentioned. When the operator catalog is empty that tool is not registered, so
 * the note must not point the model at a tool it cannot call.
 */
export const workflowNote = (collaborators: boolean): string =>
  [
    '# Workflow mode',
    '',
    'The user asked for this task to run as a workflow: orchestrate the work with run_script instead of calling tools one at a time.',
    '',
    '- Plan the task as a workflow first: which parts are independent, which depend on others, and what each part must return.',
    collaborators
      ? '- Hand self-contained parts to agents from a script: subagent for a copy of you, start_agent for a collaborator from the catalog.'
      : '- Hand self-contained parts to subagents from a script: a subagent is a copy of you with the same model and tools (you may narrow its tools).',
    '  Start independent agents together with Promise.all, give each a precise task and the exact shape of the answer you need, and combine their answers in the script.',
    '  Use agent_send in a later script for follow-up work. For one-shot agents, call agent_close in the same script after their answers are integrated; never leave finished agents idle.',
    '  Before your final answer, call agent_list and close any leftover agents from direct calls or earlier scripts unless the user asked to keep them.',
    '  Agents you start in this mode work the same way: they get run_script with the tools you give them and orchestrate their own tool calls.',
    '  If a child should delegate too, include subagent in its explicit tools and in any run_script tools list that calls it; omit its tools to inherit all of yours.',
    '  Nesting is capped at ' + MAX_AGENT_DEPTH + ' delegation tiers below main; the deepest leaf does not receive subagent or start_agent.',
    '- Do tool work in scripts too: chain dependent steps (find, read, extract), branch on results in code, run independent calls in parallel, and return only what you need.',
    '- Before every tool call, check whether it and the steps after it can be one run_script. If they can, write the script.',
    '- A script must combine at least two calls. For a single call, call the tool directly: a one-call script only adds an approval and a process.',
    '- Call a tool directly also when you must read its result yourself before you can decide what to do next.',
    '- Inside a script, start independent calls together with Promise.all; await one after another only when a call needs the previous result.',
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

/** Full guidance: subagent plus catalog collaborators. */
export const WORKFLOW_NOTE = workflowNote(true);
/** Guidance for profiles with no start_agent catalog. */
export const WORKFLOW_NOTE_SUBAGENTS_ONLY = workflowNote(false);

export const workflowNoteFor = (collaborators: boolean): string =>
  collaborators ? WORKFLOW_NOTE : WORKFLOW_NOTE_SUBAGENTS_ONLY;
