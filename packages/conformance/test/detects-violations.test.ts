import { definePlugin, type AgentLoop, type PluginEntry } from '@unagent/contracts';
import { describe, expect, it } from 'vitest';
import { agentLoopConformance } from '../src/index.ts';

const loopPlugin = (loop: AgentLoop): PluginEntry => ({
  plugin: definePlugin({ name: 'broken-loop', provides: ['agentLoop'], resolveConfig: () => undefined, apply: (ctx) => ctx.provide('agentLoop', loop) }),
});

/** Calls the model once and reports success without running the tool calls. */
const skipsTools: AgentLoop = {
  contract: 'agent-loop@1',
  async runTurn(turn) {
    await turn.callModel();
    return { status: 'completed' };
  },
};

/** Ignores interrupts until the kernel's grace period cuts it off. */
const ignoresInterrupts: AgentLoop = {
  contract: 'agent-loop@1',
  async runTurn(turn) {
    const result = await turn.callModel();
    if (result.kind === 'message') for (const call of result.message.toolCalls) await turn.runTool(call.id);
    await new Promise((resolve) => setTimeout(resolve, 6_000));
    return { status: 'completed' };
  },
};

const failing = async (loop: AgentLoop, name: string): Promise<string> => {
  const found = agentLoopConformance(() => loopPlugin(loop)).find((conformanceCase) => conformanceCase.name === name);
  if (found === undefined) throw new Error(`no case named ${name}`);
  return found.run().then(() => 'passed', (error: unknown) => String(error));
};

describe('agentLoopConformance', () => {
  it('fails a loop that never runs the tool calls', async () => {
    expect(await failing(skipsTools, 'runs every tool call of a message, then sends the results to the model')).not.toBe('passed');
  });

  it('fails a loop that does not return promptly after an interrupt', async () => {
    expect(await failing(ignoresInterrupts, 'returns promptly as interrupted when interrupted during a tool call')).toMatch(/to return after an interrupt/);
  }, 15_000);
});
