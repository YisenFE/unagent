import { configNumber, configObject, definePlugin, type AgentLoop, type TurnHandle, type TurnOutcome } from '@unagent/contracts';

export interface LoopDefaultConfig {
  /** Model requests per turn before the turn fails. */
  maxSteps: number;
}

/**
 * Model, then every tool call of the message, then model again, until the
 * model answers without tool calls. Tool calls of one message run one after
 * another; the kernel would also accept them in parallel.
 */
export const createDefaultLoop = (config: LoopDefaultConfig): AgentLoop => ({
  contract: 'agent-loop@1',
  async runTurn(turn: TurnHandle): Promise<TurnOutcome> {
    for (let step = 0; step < config.maxSteps; step += 1) {
      const result = await turn.callModel();
      if (result.kind === 'interrupted') return { status: 'interrupted', reason: 'user' };
      if (result.kind === 'failed') return { status: 'failed', error: result.error };
      if (result.message.toolCalls.length === 0) return { status: 'completed' };
      for (const call of result.message.toolCalls) await turn.runTool(call.id);
      if (turn.signal.aborted) return { status: 'interrupted', reason: 'user' };
    }
    return { status: 'failed', error: `step limit of ${config.maxSteps} reached` };
  },
});

export const loopDefault = definePlugin<LoopDefaultConfig>({
  name: 'loop-default',
  provides: ['agentLoop'],
  resolveConfig(raw) {
    const config = configObject('loop-default', raw);
    return { maxSteps: configNumber('loop-default', config, 'maxSteps', 50) };
  },
  apply(ctx, config) {
    ctx.provide('agentLoop', createDefaultLoop(config));
  },
});
