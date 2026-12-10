import type { CallId, ModelCallResult, ToolResult, TurnHandle, TurnId } from '@unagent/contracts';
import { describe, expect, it, vi } from 'vitest';
import { createDefaultLoop } from '../src/index.ts';

const signal = new AbortController().signal;

const toolCallResult = (step: number, id: string): ModelCallResult => ({
  kind: 'message',
  step,
  message: { text: '', toolCalls: [{ id: id as CallId, name: 'echo', args: {} }] },
});

const doneResult = (step: number): ModelCallResult => ({
  kind: 'message',
  step,
  message: { text: 'done', toolCalls: [] },
});

interface FakeTurn {
  turn: TurnHandle;
  callModel: ReturnType<typeof vi.fn>;
  runTool: ReturnType<typeof vi.fn>;
}

/**
 * Minimal TurnHandle backed by scripted model results. Omit `maxSteps`
 * (`undefined`) to leave the key off the handle, matching older handles that
 * predate the per-session cap.
 */
const fakeTurn = (maxSteps: number | null | undefined, plan?: ModelCallResult[]): FakeTurn => {
  let step = 0;
  const callModel = vi.fn(async (): Promise<ModelCallResult> => {
    const current = step;
    step += 1;
    return plan?.[current] ?? toolCallResult(current, `c${current + 1}`);
  });
  const runTool = vi.fn(async (): Promise<ToolResult> => ({ status: 'ok', output: null }));
  const turn = {
    turnId: 't1' as TurnId,
    signal,
    ...(maxSteps === undefined ? {} : { maxSteps }),
    history: async () => [],
    callModel,
    runTool,
  } satisfies TurnHandle;
  return { turn, callModel, runTool };
};

describe('loop-default per-turn maxSteps', () => {
  it('caps at handle.maxSteps=2 even when config.maxSteps is larger', async () => {
    const loop = createDefaultLoop({ maxSteps: 100, parallelTools: false });
    const { turn, callModel, runTool } = fakeTurn(2);

    const outcome = await loop.runTurn(turn);

    expect(outcome.status).toBe('failed');
    if (outcome.status === 'failed') expect(outcome.error).toContain('2');
    expect(callModel).toHaveBeenCalledTimes(2);
    expect(runTool).toHaveBeenCalledTimes(2);
  });

  it('treats handle.maxSteps=null as unlimited and completes past config.maxSteps=1', async () => {
    const loop = createDefaultLoop({ maxSteps: 1, parallelTools: false });
    const { turn, callModel, runTool } = fakeTurn(null, [toolCallResult(0, 'c1'), doneResult(1)]);

    const outcome = await loop.runTurn(turn);

    expect(outcome).toEqual({ status: 'completed' });
    expect(callModel).toHaveBeenCalledTimes(2);
    expect(runTool).toHaveBeenCalledTimes(1);
  });

  it('falls back to config.maxSteps=1 when the handle omits maxSteps', async () => {
    const loop = createDefaultLoop({ maxSteps: 1, parallelTools: false });
    const { turn, callModel } = fakeTurn(undefined);
    expect('maxSteps' in turn).toBe(false);

    const outcome = await loop.runTurn(turn);

    expect(outcome.status).toBe('failed');
    if (outcome.status === 'failed') expect(outcome.error).toContain('1');
    expect(callModel).toHaveBeenCalledTimes(1);
  });
});
