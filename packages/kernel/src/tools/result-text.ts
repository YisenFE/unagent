import { renderToolResult, type ToolResult } from '@unagent/contracts';
import type { EventLog } from '../log/event-log.ts';

/** Keeps the start and the real end of an oversized text result in the log and the whole text in a blob. */
export const spillResult = async (log: EventLog, result: ToolResult, maxChars: number): Promise<ToolResult> => {
  if (result.status !== 'ok' || typeof result.output !== 'string' || result.output.length <= maxChars) return result;
  const text = result.output;
  const locator = await log.putBlob(text);
  const tailChars = Math.floor(maxChars / 2);
  const headChars = maxChars - tailChars;
  return {
    status: 'ok',
    output: `${text.slice(0, headChars)}\n…[${text.length - maxChars} chars omitted]…\n${text.slice(text.length - tailChars)}`,
    truncated: { locator, totalChars: text.length, headChars, tailChars },
    // Image refs are independent of the text spill and must survive projection.
    ...(result.images === undefined ? {} : { images: result.images }),
  };
};

/** The uncut text of the result logged as event `seq`, or null when that event is not a tool result. */
export const readResultText = async (log: EventLog, seq: number): Promise<string | null> => {
  const event = log.events.find((candidate) => candidate.seq === seq);
  if (event?.type !== 'tool/result') return null;
  const { result } = event;
  return result.status === 'ok' && result.truncated !== undefined ? log.getBlob(result.truncated.locator) : renderToolResult(result);
};
