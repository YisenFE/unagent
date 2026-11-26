import { type InputMode, HarnessError } from '@unagent/contracts';
import type { Session } from './session.ts';

const violation = (message: string): HarnessError => new HarnessError('contract_violation', message);

/** The answer of one turn: the text of its last complete model message. */
const answerOf = (child: Session, turnId: string): string => {
  let answer = '';
  for (const event of child.log.events) {
    if (event.type === 'model/message' && event.turnId === turnId && !event.partial) answer = event.message.text;
  }
  return answer;
};

const busy = new WeakSet<Session>();

/**
 * Submits one task to a child and resolves with the answer of the turn that
 * consumed it. `signal` interrupts that turn (the parent's call was interrupted).
 * The input id is taken from the log: turn/started is appended while `submit`
 * is still running, so the id `submit` returns would arrive too late.
 */
export const runTask = (child: Session, task: string, signal: AbortSignal, mode?: InputMode): Promise<string> =>
  new Promise<string>((resolve, reject) => {
    const name = child.subagentName() ?? child.id;
    // One task from the launcher at a time. A turn started by a team message does not block it: the task queues and the next turn takes it.
    if (busy.has(child)) {
      reject(violation(`agent ${name} is still working on your previous task`));
      return;
    }
    busy.add(child);
    let inputId: string | undefined;
    let turnId: string | undefined;
    const interrupt = (): void => void child.interrupt();
    const done = (): void => {
      busy.delete(child);
      unsubscribe();
      signal.removeEventListener('abort', interrupt);
    };
    const unsubscribe = child.log.subscribe((event) => {
      if (event.type === 'input/accepted' && inputId === undefined && event.source === 'parent') inputId = event.inputId;
      else if (event.type === 'turn/started' && inputId !== undefined && (event.inputIds as string[]).includes(inputId)) turnId = event.turnId;
      else if (event.type === 'session/closed') {
        done();
        reject(violation(`agent ${name} was closed: ${event.reason}`));
      } else if (event.type === 'turn/completed' && event.turnId === turnId) {
        done();
        if (event.outcome.status === 'completed') resolve(answerOf(child, event.turnId));
        else reject(violation(`agent ${name} ended ${event.outcome.status}${event.outcome.status === 'failed' ? `: ${event.outcome.error}` : ''}`));
      }
    });
    if (signal.aborted) interrupt();
    else signal.addEventListener('abort', interrupt, { once: true });
    child.submit(task, 'parent', mode).catch((error: unknown) => {
      done();
      reject(error);
    });
  });
