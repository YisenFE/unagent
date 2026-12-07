import { MAX_AGENT_DEPTH } from '@unagent/contracts';
import type { AgentCatalogView, ExecContext } from '@unagent/contracts';
import { describe, expect, it, vi } from 'vitest';
import { agentCloseTool, createStartAgentTool, subagentTool } from '../src/agents.ts';

const emptyCatalog: AgentCatalogView = { models: [], capabilities: [], presets: [] };

describe('agent lifecycle guidance', () => {
  it('tells the model to close one-shot subagents before the final answer', () => {
    expect(subagentTool.description).toContain('agent_close');
    expect(subagentTool.description).toMatch(/call agent_close immediately/i);
    expect(subagentTool.description).toMatch(/before your final answer/i);
    expect(subagentTool.description).toMatch(/nest by default/i);
    expect(subagentTool.description).toContain(String(MAX_AGENT_DEPTH));
    expect(agentCloseTool.description).toMatch(/no agent_send follow-up is needed/i);
    expect(agentCloseTool.description).toMatch(/linger in the session team panel/i);
  });

  it('gives collaborating agents the same cleanup rule', () => {
    const tool = createStartAgentTool(emptyCatalog);
    expect(tool.description).toContain('agent_close');
    expect(tool.description).toMatch(/before your final answer/i);
    expect(tool.description).toMatch(/nest by default/i);
    expect(tool.description).toContain(String(MAX_AGENT_DEPTH));
  });

  it('returns a close reminder with a finished subagent result', async () => {
    const child = {
      name: 'helper',
      result: vi.fn(async () => 'finished'),
    };
    const ctx = {
      spawn: {
        spawn: vi.fn(async () => child),
      },
    } as unknown as ExecContext;

    const result = await subagentTool.execute({ task: 'do it', name: 'helper' }, ctx);

    expect(result.status).toBe('ok');
    if (result.status !== 'ok') throw new Error(result.message);
    const output = result.output as { agent: string; answer: string; open: boolean; cleanup: string };
    expect(output.agent).toBe('helper');
    expect(output.answer).toBe('finished');
    expect(output.open).toBe(true);
    expect(output.cleanup).toContain('agent_close');
    expect(output.cleanup).toContain('helper');
  });
});
