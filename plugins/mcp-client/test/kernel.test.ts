import { ok, strictEqual } from 'node:assert/strict';
import type { JsonValue, McpHub, McpServerInfo, ToolResult } from '@unagent/contracts';
import { definePlugin } from '@unagent/contracts';
import { withRig } from '@unagent/conformance';
import { FakeModel, callTool, eventsOfType, say } from '@unagent/testkit';
import { describe, it } from 'vitest';
import { syncMcpTools } from '../src/tools.ts';

/** A hub with one connected server, so the kernel path can be tested without a child process. */
const connectedHub = (): McpHub => {
  const server: McpServerInfo = {
    name: 'fixture',
    owner: 'test',
    type: 'stdio',
    target: 'fixture-server',
    status: 'connected',
    tools: [{ name: 'echo', description: 'Echoes the text it is given.', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } }],
  };
  return {
    contract: 'mcp@1',
    setServers: async () => undefined,
    servers: () => [server],
    call: async (_server, _tool, args): Promise<ToolResult> => ({ status: 'ok', output: { text: `echo: ${String((args as { text?: unknown }).text ?? '')}` } }),
    login: async () => ({ url: 'https://example.test', done: Promise.resolve() }),
    logout: async () => undefined,
    reconnect: async () => undefined,
    onChange: () => () => undefined,
    close: async () => undefined,
  };
};

/** The same wiring mcp-client applies in the daemon, over the hub above. */
const mcpPlugin = () => ({
  plugin: definePlugin<undefined>({
    name: 'test-mcp',
    provides: ['mcp'],
    inject: ['tools'],
    resolveConfig: () => undefined,
    apply(ctx) {
      const hub = connectedHub();
      ctx.provide('mcp', hub);
      const sync = syncMcpTools(hub, ctx.get('tools'));
      ctx.effect(() => sync.dispose);
    },
  }),
});

describe('an MCP tool through the kernel', () => {
  it('is offered to the model and its result comes back into the history', async () => {
    const model = new FakeModel([callTool('fixture.echo', { text: 'hi' }, 'c1'), say('done')]);
    await withRig({ model, plugins: [mcpPlugin()] }, async (rig) => {
      await rig.session.submit('use the tool', 'test');
      await rig.session.whenIdle();

      const offered = model.requests[0]?.tools.find((tool) => tool.name === 'fixture.echo');
      ok(offered !== undefined, 'the model is offered the MCP tool');
      strictEqual(offered.description.includes('Echoes the text'), true);

      const requested = eventsOfType(rig.session.log.events, 'tool/requested');
      strictEqual(requested[0]?.name, 'fixture.echo');

      const results = eventsOfType(rig.session.log.events, 'tool/result');
      const first = results[0]?.result;
      ok(first !== undefined);
      strictEqual(first.status, 'ok');
      strictEqual((first.status === 'ok' ? (first.output as JsonValue as { text: string }) : undefined)?.text, 'echo: hi');

      // The tool result reached the next request as a tool message.
      const second = model.requests[1];
      ok(second?.messages.some((message) => message.role === 'tool'));
    });
  });

  it('asks for approval on every call, because MCP annotations are not trusted', async () => {
    const model = new FakeModel([callTool('fixture.echo', { text: 'hi' }, 'c1'), say('done')]);
    const asked: string[] = [];
    await withRig({
      model,
      plugins: [mcpPlugin()],
      approver: async (request) => {
        asked.push(request.toolName);
        return { decision: 'allow', scope: 'once', by: 'test' };
      },
    }, async (rig) => {
      await rig.session.submit('use the tool', 'test');
      await rig.session.whenIdle();
      strictEqual(asked[0], 'fixture.echo');
    });
  });
});
