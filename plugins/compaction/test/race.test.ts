import {
  type CompactProgress,
  type ModelEvent,
  type ModelProvider,
  type ModelRequest,
  type SessionEvent,
} from '@unagent/contracts';
import { describe, expect, it } from 'vitest';
import {
  commitCompaction,
  CompactionCoordinator,
  createCompactCommand,
  createCompactionSalvage,
  resolveCompactionConfig,
} from '../src/index.ts';
import { LogBuilder } from './log-builder.ts';

const isSummary = (request: ModelRequest): boolean => {
  const last = request.messages.at(-1);
  return typeof last?.content === 'string' && last.content.includes('required checkpoint now');
};

/**
 * Summary model whose FIRST summary stream parks on a gate so a test can hold
 * automatic salvage inside its summarization phase while /compact is invoked.
 * Later summary streams answer immediately.
 */
class BarrierSummaryModel implements ModelProvider {
  readonly id = 'barrier';
  readonly displayName = 'barrier-model';
  readonly requests: ModelRequest[] = [];
  private parkEnabled = false;
  private releaseParked: (() => void) | null = null;
  entered: Promise<void> = Promise.resolve();
  release: (() => void) | null = null;

  parkFirstSummary(): Promise<void> {
    this.parkEnabled = true;
    this.entered = new Promise<void>((resolve) => {
      this.releaseParked = resolve;
    });
    return this.entered;
  }

  async *stream(request: ModelRequest, _signal: AbortSignal): AsyncIterable<ModelEvent> {
    this.requests.push(request);
    if (isSummary(request) && this.parkEnabled) {
      this.parkEnabled = false;
      await new Promise<void>((resolve) => {
        this.release = resolve;
        // The generator is now inside the summary call: salvage holds the lock.
        this.releaseParked?.();
      });
    }
    yield { type: 'text.delta', text: 'SUMMARY' };
    yield { type: 'finish', reason: 'stop' };
  }
}

interface Harness {
  events: SessionEvent[];
  appendEvent: (name: string, payload: unknown) => Promise<void>;
  signal: AbortSignal;
}

/** Six clean completed turns; each turn occupies four log seqs, so turn n ends at 4n. */
const buildHarness = (): Harness => {
  const log = new LogBuilder();
  for (let n = 1; n <= 6; n += 1) {
    log.input(n);
    log.start(n);
    log.answer(n, `answer ${n} `.repeat(120));
    log.complete(n);
  }
  const events: SessionEvent[] = [...log.events];
  let seq = events.at(-1)?.seq ?? 0;
  const appendEvent = async (name: string, payload: unknown): Promise<void> => {
    // Mirror EventLog: seq assignment and the push happen synchronously inside
    // the async append, before any await yields to another caller.
    seq += 1;
    events.push({
      seq,
      at: 0,
      sessionId: 's1',
      type: 'plugin/event',
      plugin: 'compaction',
      name,
      payload,
      modelVisible: true,
      ignorable: true,
    } as unknown as SessionEvent);
  };
  return { events, appendEvent, signal: new AbortController().signal };
};

const anchorThroughSeqs = (events: readonly SessionEvent[]): number[] =>
  events.flatMap((event) => {
    if (event.type !== 'plugin/event' || event.name !== 'compaction/applied') return [];
    return [(event.payload as { throughSeq: number }).throughSeq];
  });

describe('compaction concurrency (M1)', () => {
  it('serializes /compact behind an in-flight salvage and keeps anchors monotonic', async () => {
    const config = resolveCompactionConfig({});
    const coordinator = new CompactionCoordinator();
    const model = new BarrierSummaryModel();
    const harness = buildHarness();
    const reports: CompactProgress[] = [];

    const salvage = createCompactionSalvage(model, {
      keepRecentTurns: config.keepRecentTurns,
      maxSourceChars: config.maxSourceChars,
      maxToolResultChars: config.maxToolResultChars,
      triggerRatio: config.triggerRatio,
    }, coordinator);

    // ratio 0.85 -> keepForPressure yields 2 kept turns: salvage cuts at turn 4 (seq 16).
    const entered = model.parkFirstSummary();
    const salvagePromise = salvage.salvage({
      sessionId: 's1' as never,
      estimate: 8500,
      limit: 10_000,
      events: harness.events,
      signal: harness.signal,
      report: (progress) => reports.push(progress),
      appendEvent: harness.appendEvent as never,
    });
    await entered;
    expect(anchorThroughSeqs(harness.events)).toEqual([]);

    // Manual /compact 0 plans through the last completed turn (seq 24) but must
    // wait for the salvage lock instead of appending a stale-older anchor first.
    const command = createCompactCommand(config, model, coordinator);
    const commandPromise = command.run({
      sessionId: 's1' as never,
      args: '0',
      session: {
        sessionId: 's1' as never,
        signal: harness.signal,
        events: () => harness.events,
        appendEvent: harness.appendEvent as never,
      } as never,
    });
    // Give the command a microtask to reach the lock queue; it must not append yet.
    await Promise.resolve();
    await Promise.resolve();
    expect(anchorThroughSeqs(harness.events)).toEqual([]);

    model.release?.();
    const [salvaged, result] = await Promise.all([salvagePromise, commandPromise]);
    expect(salvaged).toBe(true);
    expect(result.actions[0]).toMatchObject({ type: 'print' });

    // Salvage (through 16) commits first, then /compact re-plans on its anchor
    // and extends coverage to seq 24. The chain never regresses.
    expect(anchorThroughSeqs(harness.events)).toEqual([16, 24]);
    expect(reports.some((p) => p.phase === 'done')).toBe(true);
  });

  it('runs different sessions in parallel but serializes one session', async () => {
    const coordinator = new CompactionCoordinator();
    const order: string[] = [];
    let releaseA: () => void = () => undefined;
    const gateA = new Promise<void>((resolve) => {
      releaseA = resolve;
    });

    const a = coordinator.run('s1', async () => {
      order.push('a-start');
      await gateA;
      order.push('a-end');
      return 'a';
    });
    const b = coordinator.run('s2', async () => {
      order.push('b-start');
      return 'b';
    });
    // s2 is a different session and is not blocked by s1's lock.
    await expect(b).resolves.toBe('b');
    expect(order).toEqual(['a-start', 'b-start']);

    const queued = coordinator.run('s1', async () => {
      order.push('a2-start');
      return 'a2';
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(order).not.toContain('a2-start');

    releaseA();
    await expect(a).resolves.toBe('a');
    await expect(queued).resolves.toBe('a2');
    expect(order).toEqual(['a-start', 'b-start', 'a-end', 'a2-start']);
  });

  it('drops an idle session chain so the coordinator map does not grow', async () => {
    const coordinator = new CompactionCoordinator();
    await coordinator.run('s1', async () => 'ok');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(coordinator.activeSessions()).toBe(0);
    // A later run for the same session still works after cleanup.
    expect(await coordinator.run('s1', async () => 'again')).toBe('again');
  });

  it('commitCompaction refuses to append when a newer anchor appeared', async () => {
    const harness = buildHarness();
    const payload = {
      version: 1 as const, throughSeq: 16, summary: 'old', keepRecentTurns: 2,
      sourceMessages: 3, omittedGroups: 0, model: 'fake',
    };
    let appended = false;
    // Base generation 0, but the log already has a checkpoint at seq 25.
    await harness.appendEvent('compaction/applied', { ...payload, summary: 'newer', throughSeq: 24 });
    const stale = await commitCompaction({
      events: harness.events,
      baseGeneration: 0,
      appendEvent: async () => {
        appended = true;
      },
      payload,
    });
    expect(stale).toEqual({ committed: false, reason: 'superseded' });
    expect(appended).toBe(false);

    const current = await commitCompaction({
      events: harness.events,
      baseGeneration: harness.events.at(-1)!.seq,
      appendEvent: async (name, value) => harness.appendEvent(name, value),
      payload,
    });
    expect(current).toEqual({ committed: true });
  });

  it('reports observable source/output token counts while summarizing', async () => {
    const config = resolveCompactionConfig({});
    const model = new BarrierSummaryModel();
    // No barrier this time: let the summary stream run immediately.
    const harness = buildHarness();
    const reports: CompactProgress[] = [];
    const salvage = createCompactionSalvage(model, {
      keepRecentTurns: config.keepRecentTurns,
      maxSourceChars: config.maxSourceChars,
      maxToolResultChars: config.maxToolResultChars,
      triggerRatio: config.triggerRatio,
    });
    const result = await salvage.salvage({
      sessionId: 's1' as never,
      estimate: 8500,
      limit: 10_000,
      events: harness.events,
      signal: harness.signal,
      report: (progress) => reports.push(progress),
      appendEvent: harness.appendEvent as never,
    });
    expect(result).toBe(true);
    const start = reports.find((p) => p.phase === 'start');
    expect(start?.sourceTokens).toBeGreaterThan(0);
    const streaming = reports.find((p) => p.phase === 'summarizing' && (p.outputTokens ?? 0) > 0);
    expect(streaming?.outputTokens).toBeGreaterThan(0);
    const done = reports.find((p) => p.phase === 'done');
    expect(done?.outputTokens).toBeGreaterThan(0);
  });
});
