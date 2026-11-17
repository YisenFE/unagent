import type { EmitHooks, WaterfallHandler, WaterfallHooks } from '@unagent/contracts';
import type { Scope } from './scope.ts';

/**
 * Runs waterfall handlers root-first around `final`. A handler that returns
 * without calling `next` short-circuits everything after it, including `final`.
 */
export const runWaterfall = async <K extends keyof WaterfallHooks>(
  scope: Scope,
  name: K,
  input: WaterfallHooks[K]['input'],
  final: (input: WaterfallHooks[K]['input']) => Promise<WaterfallHooks[K]['output']>,
): Promise<WaterfallHooks[K]['output']> => {
  const handlers = scope.hooks(`waterfall:${name}`) as WaterfallHandler<K>[];
  const dispatch = (index: number, value: WaterfallHooks[K]['input']): Promise<WaterfallHooks[K]['output']> => {
    const handler = handlers[index];
    if (handler === undefined) return final(value);
    return handler(value, (next) => dispatch(index + 1, next));
  };
  return dispatch(0, input);
};

/** Observers only: a throwing listener is reported and does not affect others. */
export const runEmit = <K extends keyof EmitHooks>(
  scope: Scope,
  name: K,
  payload: EmitHooks[K],
  onError: (error: unknown) => void,
): void => {
  for (const listener of scope.hooks(`emit:${name}`) as ((payload: EmitHooks[K]) => void)[]) {
    try {
      listener(payload);
    } catch (error) {
      onError(error);
    }
  }
};
