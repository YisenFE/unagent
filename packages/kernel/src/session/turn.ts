import { AGENT_LOOP_CONTRACTS, HarnessError, type AgentLoop, type InputId, type TurnId, type TurnOutcome } from '@unagent/contracts';
import type { Scope } from '../host/scope.ts';
import { newTurnId } from '../ids.ts';
import type { EventLog } from '../log/event-log.ts';
import type { ToolPipeline } from '../tools/pipeline.ts';
import { TurnController, type TurnEnding } from './turn-handle.ts';

/** How long an agent loop has to return after an interrupt. A kernel constant, not a setting. */
export const INTERRUPT_GRACE_MS = 5_000;

export interface TurnEnv {
  scope: Scope;
  log: EventLog;
  pipeline: ToolPipeline;
  cwd: string;
  maxContextTokens: number;
  signal: AbortSignal;
  onDelta: (turnId: TurnId, text: string) => void;
  onReasoning: (turnId: TurnId, text: string) => void;
}

const INTERRUPTED: TurnOutcome = { status: 'interrupted', reason: 'user' };

/** Throws when the agent loop does not implement a contract version this kernel accepts. */
export const assertAgentLoop = (loop: unknown): AgentLoop => {
  const candidate = loop as Partial<AgentLoop> | undefined;
  if (candidate === undefined) {
    throw new HarnessError('plugin_missing_dependency', 'no plugin provides "agentLoop"; add loop-default to the profile');
  }
  if (!(AGENT_LOOP_CONTRACTS as readonly unknown[]).includes(candidate.contract) || typeof candidate.runTurn !== 'function') {
    throw new HarnessError('contract_violation', `"agentLoop" must implement ${AGENT_LOOP_CONTRACTS.join(' or ')} with a runTurn method`);
  }
  return candidate as AgentLoop;
};

/** A loop may return anything at runtime; only the documented outcomes reach the log. */
const checkOutcome = (outcome: unknown): TurnOutcome => {
  const value = outcome as Partial<TurnOutcome> | undefined;
  if (value?.status === 'completed') return { status: 'completed' };
  if (value?.status === 'interrupted') return INTERRUPTED;
  if (value?.status === 'failed') return { status: 'failed', error: typeof value.error === 'string' ? value.error : 'agent loop failed' };
  throw new HarnessError('contract_violation', 'agent loop returned an unknown turn outcome');
};

/** The loop's outcome, or "interrupted" once the grace period after an interrupt has passed. */
const withGrace = (running: Promise<TurnOutcome>, signal: AbortSignal): Promise<TurnOutcome> => {
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<TurnOutcome>((resolve) => {
    const start = (): void => {
      timer = setTimeout(() => resolve(INTERRUPTED), INTERRUPT_GRACE_MS);
      timer.unref();
    };
    if (signal.aborted) start();
    else signal.addEventListener('abort', start, { once: true });
  });
  // A loop that outlives the grace period may still reject later; nothing waits for it.
  running.catch(() => undefined);
  return Promise.race([running, expired]).finally(() => clearTimeout(timer));
};

const endingOf = (outcome: TurnOutcome): TurnEnding =>
  outcome.status === 'completed' ? 'ended' : outcome.status === 'failed' ? 'failed' : 'interrupted';

/**
 * One turn: the kernel writes turn/started, hands the agent-loop plugin a
 * TurnHandle, then revokes the handle, closes open calls and writes exactly
 * one turn/completed, whatever the loop did.
 */
export const runTurn = async (env: TurnEnv, inputIds: InputId[]): Promise<TurnOutcome> => {
  const turnId = newTurnId();
  await env.log.append({ type: 'turn/started', turnId, inputIds });
  const controller = new TurnController({ ...env, turnId });
  let outcome: TurnOutcome;
  try {
    const loop = assertAgentLoop(env.scope.tryGet('agentLoop'));
    outcome = checkOutcome(await withGrace(loop.runTurn(controller.handle), env.signal));
  } catch (cause) {
    outcome = { status: 'failed', error: cause instanceof Error ? cause.message : String(cause) };
  }
  await controller.finish(endingOf(outcome));
  await env.log.append({ type: 'turn/completed', turnId, outcome });
  return outcome;
};
