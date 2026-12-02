import { PassThrough } from 'node:stream';
import { FakeModel, say } from '@unagent/testkit';
import { commandsCore } from '@unagent/plugin-commands-core';
import { afterEach, describe, expect, it } from 'vitest';
import type { RemoteError } from '@unagent/protocol';
import { startTestDaemon, type TestDaemon } from '../../../test/support/daemon.ts';
import { TuiApp } from '../src/index.ts';
import { CommandMenu, executeSlashCommand, matchCommands, menuPrefix, parseSlashCommand } from '../src/commands.ts';
import { VirtualTerminal } from './vt.ts';

let daemon: TestDaemon | undefined;
let app: TuiApp | undefined;
afterEach(async () => {
  app?.close();
  await daemon?.stop();
  app = undefined;
  daemon = undefined;
});

const until = async (check: () => boolean, show: () => string): Promise<void> => {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > 5_000) throw new Error(`timed out; screen:\n${show()}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

const startInteractive = async (model = new FakeModel()) => {
  daemon = await startTestDaemon({ model, extra: [{ plugin: commandsCore }] });
  const input = new PassThrough();
  const output = new PassThrough();
  const vt = new VirtualTerminal(80);
  output.on('data', (chunk: Buffer) => vt.write(chunk.toString('utf8')));
  app = new TuiApp({ socketPath: daemon.server.socketPath, cwd: '/tmp', input, output, interactive: true, color: false, columns: () => 80 });
  await app.start();
  const screen = (): string => vt.screen().join('\n');
  await until(() => screen().includes('deepseek') || screen().includes('fake'), screen);
  return { input, screen, app };
};

describe('slash command parsing', () => {
  it('treats "/name args" as a command but not paths', () => {
    expect(parseSlashCommand('/exit')).toEqual({ name: 'exit', args: '' });
    expect(parseSlashCommand('/Model  deepseek-v4-pro ')).toEqual({ name: 'model', args: 'deepseek-v4-pro' });
    expect(parseSlashCommand('/')).toEqual({ name: '', args: '' });
    expect(parseSlashCommand('/usr/bin/env node')).toBeNull();
    expect(parseSlashCommand('explain /exit')).toBeNull();
  });

  it('opens the menu only while the first word is typed, and filters by name then alias', () => {
    expect(menuPrefix('/')).toBe('');
    expect(menuPrefix('/ex')).toBe('ex');
    expect(menuPrefix('/exit now')).toBeNull();
    const commands = [{ name: 'exit', description: '', aliases: ['quit'] }, { name: 'help', description: '', aliases: [] }];
    expect(matchCommands(commands, '').map((entry) => entry.name)).toEqual(['exit', 'help']);
    expect(matchCommands(commands, 'q').map((entry) => entry.name)).toEqual(['exit']);
  });

  it('routes Enter by command selection type instead of sending the typed text', () => {
    const menu = new CommandMenu();
    const prompt = [{ name: 'workflow', description: '', aliases: [], selection: 'insert' as const }];
    const setting = [{ name: 'model', description: '', aliases: [] }];
    // Prompt commands fill the input; settings/actions run immediately, for Enter and Tab alike.
    expect(menu.act('accept', '/workflow', prompt)).toEqual({ type: 'complete', text: '/workflow ', name: 'workflow' });
    expect(menu.act('accept', '/model', setting)).toEqual({ type: 'run', name: 'model' });
    expect(menu.act('complete', '/workflow', prompt)).toEqual({ type: 'complete', text: '/workflow ', name: 'workflow' });
    expect(menu.act('complete', '/model', setting)).toEqual({ type: 'run', name: 'model' });
    // No highlighted item: Enter does not submit either.
    expect(menu.act('accept', '/zzz', [])).toEqual({ type: 'redraw' });
  });

  it('only captures Enter while a command actually matches', () => {
    const menu = new CommandMenu();
    menu.commands = [{ name: 'model', description: '', aliases: [] }];
    expect(menu.open('/model', false)).toBe(true);
    expect(menu.open('/mo', false)).toBe(true);
    // No match: the menu shows its hint, but Enter must go on to submit the text.
    expect(menu.open('/zzz', false)).toBe(false);
  });
});

describe('slash commands in the TUI', () => {
  it('lists commands when "/" is typed and exits with /exit, leaving the session running', async () => {
    const { input, screen } = await startInteractive();
    const sessionId = app?.client.sessionId;
    input.write('/');
    await until(() => screen().includes('❯ /approval'), screen);
    expect(screen()).toContain('/exit');
    expect(screen()).toContain('Exit unAgent (the session keeps running) (/quit)');
    expect(screen()).toContain('Enter/Tab select · Esc close');
    input.write('ex');
    await until(() => screen().includes('❯ /exit'), screen);
    // Still the raw string while merely highlighted.
    expect(screen()).not.toContain('❯ exit\n');
    // /exit is an action: Enter selects it and runs it at once, it does not fill the input.
    input.write('\r');
    await app?.closed;
    expect(sessionId === undefined ? undefined : daemon?.kernel.sessions.get(sessionId)?.state).toBe('idle');
  });

  it('Enter on a prompt command fills the input as a chip instead of sending', async () => {
    const { input, screen } = await startInteractive();
    input.write('/workflow');
    await until(() => screen().includes('Run a prompt as a workflow'), screen);
    input.write('\r');
    // Still running: the command was selected into the input, not executed (no usage message).
    await until(() => screen().includes('❯ workflow') && !screen().includes('Enter/Tab select'), screen);
    expect(screen()).not.toContain('usage: /workflow');
    app?.close();
    await app?.closed;
  });

  it('Enter on a setting command runs it instead of filling the input', async () => {
    const { input, screen } = await startInteractive();
    input.write('/model');
    await until(() => screen().includes('List the models this session may run'), screen);
    input.write('\r');
    // The model command runs at once (this fake session has no configured models).
    await until(() => screen().includes('no models are configured'), screen);
    expect(screen()).not.toContain('❯ model');
  });

  it('closes the menu on Esc', async () => {
    const { input, screen } = await startInteractive();
    input.write('/ex');
    await until(() => screen().includes('❯ /exit'), screen);
    input.write('\u001b');
    await until(() => !screen().includes('Exit unAgent (the session keeps running)'), screen);
  });

  it('sends a leading /word that matches no command to the model', async () => {
    const model = new FakeModel([say('ok')]);
    const { input, screen } = await startInteractive(model);
    input.write('/nothing');
    // The hint still shows, but Enter is no longer swallowed by the menu.
    await until(() => screen().includes('no matching command'), screen);
    input.write('\r');
    await until(() => model.requests.length > 0, screen);
    expect(screen()).not.toContain('unknown command');
    expect(JSON.stringify(model.requests[0])).toContain('/nothing');
  });

  it('sends "/word args" to the model when no such command exists', async () => {
    const model = new FakeModel([say('ok')]);
    const { input, screen } = await startInteractive(model);
    input.write('/tmp is broken, please look');
    input.write('\r');
    await until(() => model.requests.length > 0, screen);
    expect(JSON.stringify(model.requests[0])).toContain('/tmp is broken');
    expect(screen()).not.toContain('unknown command');
  });

  it('runs /quit as an alias in line mode', async () => {
    daemon = await startTestDaemon({ model: new FakeModel(), extra: [{ plugin: commandsCore }] });
    const input = new PassThrough();
    const output = new PassThrough();
    app = new TuiApp({ socketPath: daemon.server.socketPath, cwd: '/tmp', input, output, interactive: false, color: false });
    await app.start();
    await new Promise((resolve) => setTimeout(resolve, 100));
    input.write('/quit\n');
    await app.closed;
  });

  it('rejects unknown commands over the protocol with command_not_found', async () => {
    daemon = await startTestDaemon({ model: new FakeModel(), extra: [{ plugin: commandsCore }] });
    const raw = await daemon.connect();
    await raw.initialize();
    const { sessionId } = await raw.client.call('session.create', { cwd: '/tmp' });
    expect(await raw.client.call('command.list', { sessionId })).toEqual({
      commands: [
        expect.objectContaining({ name: 'approval', selection: 'run' }),
        expect.objectContaining({ name: 'code', aliases: ['ptc'], selection: 'run' }),
        expect.objectContaining({ name: 'exit', aliases: ['quit'], selection: 'run' }),
        expect.objectContaining({ name: 'init', aliases: ['knowledge-init'], argumentHint: '[focus]', selection: 'run' }),
        expect.objectContaining({ name: 'model', argumentHint: '[name] [effort]', selection: 'run' }), expect.objectContaining({ name: 'workflow', selection: 'insert' }),
      ],
    });
    expect(await raw.client.call('command.run', { sessionId, name: 'exit', args: '' })).toEqual({ actions: [{ type: 'exit' }] });
    const error = await raw.client.call('command.run', { sessionId, name: 'nope', args: '' }).catch((cause: unknown) => cause);
    expect((error as RemoteError).data).toEqual({ kind: 'command_not_found', retryable: false });
  });
});

describe('executeSlashCommand before the command list arrives', () => {
  it('sends the command to the daemon instead of calling it unknown', async () => {
    const printed: string[] = [];
    const ran: string[] = [];
    await executeSlashCommand({
      commands: () => [],
      run: async (name) => { ran.push(name); return { actions: [] }; },
      print: (line) => printed.push(line),
      exit: () => undefined,
      echo: (typed) => typed,
      error: (message) => message,
      sanitize: (text) => text,
      menu: () => undefined,
    }, parseSlashCommand('/mcp tools demo') ?? { name: 'mcp', args: 'tools demo' }, '/mcp tools demo');
    expect(ran).toEqual(['mcp']);
    expect(printed).toEqual(['/mcp tools demo']);
  });
});
