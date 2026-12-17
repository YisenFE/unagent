import { configNumber, configObject, definePlugin } from '@unagent/contracts';
import { DEFAULT_LIMITS, createNodeRunner, type RunnerLimits } from './runner.ts';

export { DEFAULT_LIMITS, createNodeRunner, launchArgs, permissionFlag, type RunnerLimits } from './runner.ts';

/** Runs model-written plugins in sandboxed Node processes: no files, network, child processes or secrets. */
export const pluginRunnerNode = definePlugin<RunnerLimits>({
  name: 'plugin-runner-node',
  description: 'Runs model-written plugins in a sandboxed Node process.',
  provides: ['pluginRunner'],
  resolveConfig(raw) {
    const config = configObject('plugin-runner-node', raw);
    return {
      memoryMb: configNumber('plugin-runner-node', config, 'memoryMb', DEFAULT_LIMITS.memoryMb),
      startTimeoutMs: configNumber('plugin-runner-node', config, 'startTimeoutMs', DEFAULT_LIMITS.startTimeoutMs),
      callTimeoutMs: configNumber('plugin-runner-node', config, 'callTimeoutMs', DEFAULT_LIMITS.callTimeoutMs),
    };
  },
  apply(ctx, config) {
    ctx.provide('pluginRunner', createNodeRunner(config));
  },
});
