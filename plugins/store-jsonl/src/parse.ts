import { HarnessError, type LogHeader, type SessionEvent } from '@unagent/contracts';

export interface ParsedLog {
  header: LogHeader;
  events: SessionEvent[];
  /** Byte length of the valid prefix; anything after it is an incomplete trailing record. */
  validBytes: number;
}

const NEWLINE = 0x0a;

const parseLine = (line: string): unknown => {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
};

const isHeader = (value: unknown): value is LogHeader =>
  typeof value === 'object' && value !== null && typeof (value as LogHeader).formatVersion === 'number'
  && typeof (value as LogHeader).sessionId === 'string';

const isEvent = (value: unknown, expectedSeq: number): value is SessionEvent =>
  typeof value === 'object' && value !== null && (value as SessionEvent).seq === expectedSeq
  && typeof (value as SessionEvent).type === 'string';

/**
 * Parses a JSONL session log. Only the final record may be damaged (a crash
 * mid-write); damage anywhere else means the file cannot be trusted.
 */
export const parseLog = (buffer: Buffer, file: string): ParsedLog => {
  const records: { value: unknown; end: number }[] = [];
  let start = 0;
  for (let index = buffer.indexOf(NEWLINE); index >= 0; index = buffer.indexOf(NEWLINE, start)) {
    records.push({ value: parseLine(buffer.subarray(start, index).toString('utf8')), end: index + 1 });
    start = index + 1;
  }
  const hasPartialTail = start < buffer.length;
  const [first, ...rest] = records;
  if (first === undefined || !isHeader(first.value)) {
    throw new HarnessError('log_corrupt', `${file}: missing or invalid header`);
  }
  const events: SessionEvent[] = [];
  let validBytes = first.end;
  for (const [index, record] of rest.entries()) {
    const isLast = index === rest.length - 1 && !hasPartialTail;
    if (!isEvent(record.value, events.length + 1)) {
      if (isLast) break;
      throw new HarnessError('log_corrupt', `${file}: invalid record at line ${index + 2}`);
    }
    events.push(record.value);
    validBytes = record.end;
  }
  return { header: first.value, events, validBytes };
};
