import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { McpHub, McpServerInfo } from '@unagent/contracts';
import { createToolRegistry, Scope } from '@unagent/kernel';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSessionMcpHook } from '../src/session-mcp.ts';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const MODEL = '[model]\nbase_url = "https://example.test"\nmodel = "m"\napi_key = "sk-test"\n';

const fakeHub = (): { hub: McpHub; setServers: ReturnType<typeof vi.fn> } => {
  const setServers = vi.fn(async () => undefined);
  const server: McpServerInfo = {
    name: 'notes',
    owner: 'settings',
    type: 'stdio',
    target: 'notes-mcp',
    status: 'connected',
    tools: [{ name: 'search', description: 'search notes', inputSchema: { type: 'object', properties: {} } }],
  };
  const hub = {
    contract: 'mcp@1',
    setServers,
    servers: () => [server],
    onChange: () => () => undefined,
    call: vi.fn(),
  } as unknown as McpHub;
  return { hub, setServers };
};

describe('createSessionMcpHook', () => {
  it('reconciles fresh settings and syncs tools into the session registry, removing them on dispose', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'unagent-mcp-session-'));
    dirs.push(dir);
    const file = join(dir, 'settings.toml');
    await writeFile(
      file,
      `${MODEL}
[mcp.servers.notes]
command = "notes-mcp"
args = ["--stdio"]
`,
      'utf8',
    );

    const { hub, setServers } = fakeHub();
    const root = new Scope('root');
    root.provide('mcp', hub);
    const rootTools = createToolRegistry();
    root.provide('tools', rootTools);

    const session = root.fork('s1');
    const sessionTools = createToolRegistry();
    session.provide('tools', sessionTools);

    const hook = createSessionMcpHook(file);
    await hook(session);

    // Reconciliation is intentionally fire-and-forget so a slow server does not
    // block session creation; wait for the serialized call to land.
    await vi.waitFor(() => expect(setServers).toHaveBeenCalledWith('settings', [
      expect.objectContaining({ name: 'notes', owner: 'settings', config: expect.objectContaining({ command: 'notes-mcp' }) }),
    ]));
    expect(sessionTools.get('notes.search')?.name).toBe('notes.search');
    // The shared/root table is not mutated by the per-session sync.
    expect(rootTools.get('notes.search')).toBeUndefined();

    await session.dispose();
    expect(sessionTools.get('notes.search')).toBeUndefined();
  });

  it('gives two sessions independent registries from one shared hub', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'unagent-mcp-session-'));
    dirs.push(dir);
    const file = join(dir, 'settings.toml');
    await writeFile(
      file,
      `${MODEL}
[mcp.servers.notes]
command = "notes-mcp"
`,
      'utf8',
    );

    const { hub, setServers } = fakeHub();
    const root = new Scope('root');
    root.provide('mcp', hub);
    root.provide('tools', createToolRegistry());

    const hook = createSessionMcpHook(file);
    const a = root.fork('a');
    const toolsA = createToolRegistry();
    a.provide('tools', toolsA);
    const b = root.fork('b');
    const toolsB = createToolRegistry();
    b.provide('tools', toolsB);

    await hook(a);
    await hook(b);
    await vi.waitFor(() => expect(setServers).toHaveBeenCalled());

    expect(toolsA.get('notes.search')).toBeDefined();
    expect(toolsB.get('notes.search')).toBeDefined();
    // Disposing A only removes A's registration.
    await a.dispose();
    expect(toolsA.get('notes.search')).toBeUndefined();
    expect(toolsB.get('notes.search')).toBeDefined();
    await b.dispose();
  });
});
