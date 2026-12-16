import { HarnessError, definePlugin, type ModelProvider, type ModelRequest } from '@unagent/contracts';

const setupRequiredError = (): HarnessError =>
  new HarnessError('setup_required', 'Model setup is incomplete; complete the first-run wizard and restart the daemon');

/**
 * The only model visible while the daemon is in first-run setup mode. Setup RPC
 * never starts a session, but the kernel profile check still requires a model
 * service. If a bug or direct kernel use reaches this provider, fail closed with
 * the structured setup error instead of attempting a network request.
 */
const setupModelProvider: ModelProvider = {
  id: 'unagent-setup-required',
  displayName: 'Setup required',
  reasoning: undefined,
  serverTools: [],
  stream(_request: ModelRequest, _signal: AbortSignal): AsyncIterable<never> {
    return {
      [Symbol.asyncIterator]() {
        return {
          async next(): Promise<IteratorResult<never>> {
            throw setupRequiredError();
          },
        };
      },
    };
  },
};

export const setupModelPlugin = definePlugin({
  name: 'unagent-setup-model',
  provides: ['model'],
  resolveConfig: () => ({}),
  apply(ctx) {
    ctx.provide('model', setupModelProvider);
  },
});
