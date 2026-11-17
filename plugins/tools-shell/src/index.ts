import { configNumber, configObject, definePlugin, type JsonValue, type ToolDefinition } from '@unagent/contracts';

export interface ToolsShellConfig {
  defaultTimeoutMs: number;
  maxTimeoutMs: number;
}

export const createShellTool = (config: ToolsShellConfig): ToolDefinition => ({
  name: 'shell',
  description: 'Run a shell command (/bin/sh -c) in the workspace root. Returns exit code, stdout and stderr.',
  input: {
    type: 'object',
    properties: { command: { type: 'string', minLength: 1 }, timeoutMs: { type: 'integer', minimum: 1, maximum: config.maxTimeoutMs } },
    required: ['command'],
    additionalProperties: false,
  },
  annotations: { destructive: true },
  async execute(input, ctx) {
    const { command, timeoutMs } = input as { command: string; timeoutMs?: number };
    try {
      const result = await ctx.shell.exec(command, { timeoutMs: timeoutMs ?? config.defaultTimeoutMs, signal: ctx.signal });
      const output: JsonValue = { exitCode: result.exitCode, timedOut: result.timedOut, stdout: result.stdout, stderr: result.stderr };
      return { status: 'ok', output };
    } catch (error) {
      return { status: 'error', code: 'failed', message: error instanceof Error ? error.message : String(error) };
    }
  },
});

export const toolsShell = definePlugin<ToolsShellConfig>({
  name: 'tools-shell',
  inject: ['tools'],
  resolveConfig(raw) {
    const config = configObject('tools-shell', raw);
    return {
      defaultTimeoutMs: configNumber('tools-shell', config, 'defaultTimeoutMs', 120_000),
      maxTimeoutMs: configNumber('tools-shell', config, 'maxTimeoutMs', 600_000),
    };
  },
  apply(ctx, config) {
    ctx.effect(() => ctx.get('tools').register(createShellTool(config)));
  },
});
