import { asCallId, type AssistantMessage, type InputId, type ModelProvider, type ModelRequest, type TokenUsage, type ToolCall, type TurnId, type TurnOutcome } from '@unagent/contracts';
import type { Scope } from '../host/scope.ts';
import { newCallId, newTurnId } from '../ids.ts';
import type { EventLog } from '../log/event-log.ts';
import type { ToolPipeline } from '../tools/pipeline.ts';
import { deriveMessages } from './derive.ts';
import { findOpenCalls } from './open-calls.ts';

export interface TurnEnv {
  scope: Scope;
  log: EventLog;
  pipeline: ToolPipeline;
  cwd: string;
  maxSteps: number;
  maxContextTokens: number;
  signal: AbortSignal;
  onDelta: (turnId: TurnId, text: string) => void;
  onReasoning: (turnId: TurnId, text: string) => void;
}

/** Copies only the usage fields, so provider-specific extras never reach the log. */
const toUsage = (event: TokenUsage): TokenUsage => ({
  input: event.input,
  output: event.output,
  ...(event.cached === undefined ? {} : { cached: event.cached }),
  ...(event.reasoning === undefined ? {} : { reasoning: event.reasoning }),
});

/** Rough size check (4 chars per token); the guard only needs the order of magnitude. */
const estimateTokens = (request: ModelRequest): number => Math.ceil(JSON.stringify(request).length / 4);

type StepResult =
  | { kind: 'message'; message: AssistantMessage }
  | { kind: 'interrupted'; partialText: string; reasoning: string }
  | { kind: 'failed'; error: string; partialText: string };

const withReasoning = (message: Omit<AssistantMessage, 'reasoning'>, reasoning: string): AssistantMessage =>
  reasoning === '' ? message : { ...message, reasoning };

const streamStep = async (env: TurnEnv, model: ModelProvider, turnId: TurnId, step: number): Promise<StepResult> => {
  const prompt = env.scope.tryGet('prompt');
  const request = {
    system: prompt === undefined ? '' : await prompt.build(env.cwd),
    messages: deriveMessages(env.log.events),
    tools: env.scope.get('tools').list().map(({ name, description, input }) => ({ name, description, input })),
  };
  const estimate = estimateTokens(request);
  if (estimate > env.maxContextTokens) {
    return { kind: 'failed', error: `request is about ${estimate} tokens, above the ${env.maxContextTokens} token limit`, partialText: '' };
  }
  let text = '';
  let reasoning = '';
  const toolCalls: ToolCall[] = [];
  let usage: TokenUsage | undefined;
  try {
    for await (const event of model.stream(request, env.signal)) {
      if (env.signal.aborted) break;
      if (event.type === 'usage') {
        usage = toUsage(event);
      } else if (event.type === 'reasoning.delta') {
        reasoning += event.text;
        env.onReasoning(turnId, event.text);
      } else if (event.type === 'text.delta') {
        text += event.text;
        env.onDelta(turnId, event.text);
      } else if (event.type === 'tool.call') {
        toolCalls.push({ id: event.id === '' ? newCallId() : asCallId(event.id), name: event.name, args: event.args });
      }
    }
  } catch (cause) {
    if (env.signal.aborted) return { kind: 'interrupted', partialText: text, reasoning };
    return { kind: 'failed', error: cause instanceof Error ? cause.message : String(cause), partialText: text };
  } finally {
    // Tokens are billed even when the step is interrupted or fails, so record what the provider reported.
    if (usage !== undefined) await env.log.append({ type: 'model/usage', turnId, step, usage });
  }
  if (env.signal.aborted) return { kind: 'interrupted', partialText: text, reasoning };
  return { kind: 'message', message: withReasoning({ text, toolCalls }, reasoning) };
};

const INTERRUPTED: TurnOutcome = { status: 'interrupted', reason: 'user' };

const runSteps = async (env: TurnEnv, turnId: TurnId): Promise<TurnOutcome> => {
  const model = env.scope.get('model');
  for (let step = 0; step < env.maxSteps; step += 1) {
    if (env.signal.aborted) return INTERRUPTED;
    await env.log.append({ type: 'step/started', turnId, step });
    const result = await streamStep(env, model, turnId, step);
    if (result.kind === 'interrupted') {
      // Text the user already saw stays model-visible; incomplete tool calls are dropped.
      if (result.partialText !== '' || result.reasoning !== '') {
        const message = withReasoning({ text: result.partialText, toolCalls: [] }, result.reasoning);
        await env.log.append({ type: 'model/message', turnId, step, message, partial: true });
      }
      return INTERRUPTED;
    }
    if (result.kind === 'failed') {
      await env.log.append({ type: 'model/attempt', turnId, step, error: result.error, partialText: result.partialText });
      return { status: 'failed', error: result.error };
    }
    await env.log.append({ type: 'model/message', turnId, step, message: result.message, partial: false });
    if (result.message.toolCalls.length === 0) return { status: 'completed' };
    for (const call of result.message.toolCalls) await env.pipeline.run(call, turnId, env.signal);
  }
  return { status: 'failed', error: `step limit of ${env.maxSteps} reached` };
};

/** One turn: consumes inputs, loops model/tool steps, ends with exactly one turn/completed. */
export const runTurn = async (env: TurnEnv, inputIds: InputId[]): Promise<TurnOutcome> => {
  const turnId = newTurnId();
  await env.log.append({ type: 'turn/started', turnId, inputIds });
  let outcome: TurnOutcome;
  try {
    outcome = await runSteps(env, turnId);
  } catch (cause) {
    outcome = { status: 'failed', error: cause instanceof Error ? cause.message : String(cause) };
    for (const open of findOpenCalls(env.log.events, turnId)) {
      const message = open.started ? 'turn failed; the call may have partially executed' : 'turn failed; the call was not executed';
      await env.log.append({ type: 'tool/result', callId: open.callId, result: { status: 'error', code: 'interrupted', message } });
    }
  }
  await env.log.append({ type: 'turn/completed', turnId, outcome });
  return outcome;
};
