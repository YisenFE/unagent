import {
  HarnessError,
  MAX_SUBAGENT_DEPTH,
  type CallId,
  type ChildSession,
  type SessionEvent,
  type SubagentSpec,
} from '@unagent/contracts';
import type { Session } from './session.ts';

const violation = (message: string): HarnessError => new HarnessError('contract_violation', message);

export interface ChildPlan {
  task: string;
  tools: string[];
  cwd: string;
  depth: number;
}

/** Checks a spawn request against the parent; capabilities may only narrow. */
export const planChild = async (parent: Session, spec: SubagentSpec): Promise<ChildPlan> => {
  const depth = parent.depth + 1;
  if (depth > MAX_SUBAGENT_DEPTH) throw violation(`subagents may nest at most ${MAX_SUBAGENT_DEPTH} levels deep`);
  if (typeof spec.task !== 'string' || spec.task.trim() === '') throw violation('a subagent needs a non-empty task');
  const parentTools = parent.toolNames();
  const tools = spec.tools ?? parentTools;
  if (!Array.isArray(tools) || tools.some((tool) => typeof tool !== 'string')) throw violation('subagent tools must be a list of tool names');
  const extra = tools.filter((tool) => !parentTools.includes(tool));
  if (extra.length > 0) throw violation(`a subagent cannot use tools its parent cannot: ${extra.join(', ')}`);
  // The parent's workspace rejects paths outside it, so a child can never leave the parent's directory.
  const cwd = await parent.resolvePath(spec.cwd ?? '.');
  return { task: spec.task, tools: [...new Set(tools)], cwd, depth };
};

/** The answer of the child's first turn: the text of its last complete model message. */
const answerOf = (events: readonly SessionEvent[], turnId: string): string => {
  let answer = '';
  for (const event of events) {
    if (event.type === 'model/message' && event.turnId === turnId && !event.partial) answer = event.message.text;
  }
  return answer;
};

/**
 * Wraps a child session: its first turn's answer is delivered at most once,
 * and the parent's turn signal interrupts the child.
 */
export const watchChild = (child: Session, parentCall: CallId, signal: AbortSignal): ChildSession => {
  const answer = new Promise<string>((resolve, reject) => {
    const unsubscribe = child.log.subscribe((event) => {
      if (event.type !== 'turn/completed') return;
      unsubscribe();
      signal.removeEventListener('abort', interrupt);
      if (event.outcome.status === 'completed') resolve(answerOf(child.log.events, event.turnId));
      else reject(violation(`subagent ${child.id} (call ${parentCall}) ended ${event.outcome.status}${event.outcome.status === 'failed' ? `: ${event.outcome.error}` : ''}`));
    });
    const interrupt = (): void => void child.interrupt();
    if (signal.aborted) interrupt();
    else signal.addEventListener('abort', interrupt, { once: true });
  });
  // Callers that never ask for the result must not see an unhandled rejection.
  answer.catch(() => undefined);
  return { sessionId: child.id, result: () => answer };
};
