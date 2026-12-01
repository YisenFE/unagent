import { asInputId, asSessionId, asTurnId, type SessionEvent } from '@unagent/contracts';

/** Minimal fluent log builder: assigns seqs like EventLog and produces typed-enough events. */
export class LogBuilder {
  seq = 0;
  readonly events: SessionEvent[] = [];

  add(type: SessionEvent['type'], body: Record<string, unknown> = {}): number {
    this.seq += 1;
    this.events.push({ seq: this.seq, at: 0, sessionId: asSessionId('s1'), type, ...body } as unknown as SessionEvent);
    return this.seq;
  }

  input(n: number, text = `question ${n}`): number {
    return this.add('input/accepted', { inputId: asInputId(`i${n}`), text, source: 'test' });
  }

  start(n: number): number {
    return this.add('turn/started', { turnId: asTurnId(`t${n}`), inputIds: [asInputId(`i${n}`)] });
  }

  answer(n: number, text = `answer ${n}`): number {
    return this.add('model/message', { turnId: asTurnId(`t${n}`), step: 0, message: { text, toolCalls: [] }, partial: false });
  }

  complete(n: number): number {
    return this.add('turn/completed', { turnId: asTurnId(`t${n}`), outcome: { status: 'completed' } });
  }

  /** One clean user→answer→completed turn. */
  turn(n: number, answerText?: string): number {
    this.input(n);
    this.start(n);
    this.answer(n, answerText ?? `answer ${n}`);
    return this.complete(n);
  }

  compaction(summary: string, throughSeq: number): number {
    return this.add('plugin/event', {
      plugin: 'compaction',
      name: 'compaction/applied',
      payload: {
        version: 1, throughSeq, summary, keepRecentTurns: 1, sourceMessages: 1, omittedGroups: 0, model: 'fake',
      },
      modelVisible: true,
      ignorable: true,
    });
  }
}
