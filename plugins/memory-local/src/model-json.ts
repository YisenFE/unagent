import type { ModelProvider } from '@unagent/contracts';
import { isObject } from './types.ts';

export const collectModelText = async (
  model: ModelProvider | undefined,
  request: { system: string; prompt: string },
  options: { timeoutMs: number; signal?: AbortSignal },
): Promise<string> => {
  if (!model) throw new Error('no model provider');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('memory model timeout')), options.timeoutMs);
  timer.unref?.();
  const onAbort = (): void => controller.abort(options.signal?.reason);
  options.signal?.addEventListener('abort', onAbort, { once: true });
  try {
    let text = '';
    const stream = model.stream({
      system: request.system,
      messages: [{ role: 'user', content: request.prompt }],
      tools: [],
    }, controller.signal);
    for await (const event of stream) if (event.type === 'text.delta') text += event.text;
    return text.trim();
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onAbort);
  }
};

export const parseModelJson = <T>(text: string, guard: (value: unknown) => value is T): T => {
  let candidate = text.trim();
  const fence = candidate.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence?.[1]) candidate = fence[1].trim();
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('model did not return a JSON object');
  const parsed: unknown = JSON.parse(candidate.slice(start, end + 1));
  if (!guard(parsed)) throw new Error('model JSON failed schema guard');
  return parsed;
};

export const stringArray = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && item.trim() !== '') : [];

export const guardExtractionJson = (value: unknown): value is {
  summary: string; slug?: string; decision?: unknown; confidence?: unknown; outcome?: unknown; stability?: unknown;
  keywords?: unknown; tags?: unknown; preferences?: unknown; facts?: unknown; evidence?: unknown; qualityReason?: unknown;
} => isObject(value) && typeof value.summary === 'string';

export const guardConsolidationJson = (value: unknown): value is Record<string, unknown> => isObject(value);
