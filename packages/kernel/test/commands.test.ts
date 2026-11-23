import { definePlugin, isHarnessError, type CommandDefinition } from '@unagent/contracts';
import { FakeModel, testProfile } from '@unagent/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { createCommandRegistry, createKernel, localPrincipal, type Kernel } from '../src/index.ts';

let kernel: Kernel | undefined;
afterEach(async () => {
  await kernel?.dispose();
  kernel = undefined;
});

const command = (name: string, aliases: string[] = []): CommandDefinition => ({
  name, aliases, description: `${name} command`, run: async (ctx) => ({ actions: [{ type: 'print', text: `${name}:${ctx.args}` }] }),
});

describe('command registry', () => {
  it('looks up by name or alias, case-insensitively, and lists sorted', () => {
    const registry = createCommandRegistry();
    registry.register(command('zeta'));
    registry.register(command('exit', ['quit']));
    expect(registry.get('QUIT')?.name).toBe('exit');
    expect(registry.list().map((entry) => entry.name)).toEqual(['exit', 'zeta']);
  });

  it('rejects invalid and duplicate names, aliases included, and unregisters cleanly', () => {
    const registry = createCommandRegistry();
    const dispose = registry.register(command('exit', ['quit']));
    expect(() => registry.register(command('quit'))).toThrow(/already registered/);
    expect(() => registry.register(command('Bad Name'))).toSatisfy((run: () => unknown) => {
      try {
        run();
        return false;
      } catch (error) {
        return isHarnessError(error, 'config_invalid');
      }
    });
    void dispose();
    expect(registry.get('quit')).toBeUndefined();
    registry.register(command('quit'));
  });

  it('lets a plugin add a command that the command bus runs', async () => {
    const plugin = definePlugin<undefined>({
      name: 'echo-command', inject: ['commands'], resolveConfig: () => undefined,
      apply: (ctx) => ctx.effect(() => ctx.get('commands').register(command('echo'))),
    });
    const { plugins } = testProfile({ model: new FakeModel() });
    kernel = await createKernel({ plugins: [...plugins, { plugin }] });
    const session = await kernel.sessions.create({ cwd: '/w' });
    const me = localPrincipal('t');
    expect(kernel.bus.listCommands(me, session.id)).toEqual([{ name: 'echo', description: 'echo command', aliases: [] }]);
    expect(await kernel.bus.runCommand(me, session.id, 'echo', '  hi  ')).toEqual({ actions: [{ type: 'print', text: 'echo:hi' }] });
    await expect(kernel.bus.runCommand(me, session.id, 'nope', '')).rejects.toSatisfy((error) => isHarnessError(error, 'command_not_found'));
  });
});
