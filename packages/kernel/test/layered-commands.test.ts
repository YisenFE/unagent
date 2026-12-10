import { describe, expect, it } from 'vitest';
import { createCommandRegistry, layeredCommandRegistry } from '../src/commands/registry.ts';
import type { CommandDefinition } from '@unagent/contracts';

const command = (name: string): CommandDefinition => ({
  name,
  description: name,
  run: async () => ({ actions: [] }),
});

describe('layeredCommandRegistry', () => {
  it('lists parent and local commands, with local winning name collisions', () => {
    const parent = createCommandRegistry();
    parent.register(command('global'));
    parent.register(command('shared'));

    const layered = layeredCommandRegistry(parent);
    layered.register(command('local'));
    layered.register({ ...command('shared'), description: 'local override' });

    const names = layered.list().map((c) => c.name);
    expect(names).toEqual(['global', 'local', 'shared']);
    expect(layered.get('shared')?.description).toBe('local override');
    expect(layered.get('global')?.name).toBe('global');
  });

  it('keeps local registrations out of the parent registry', () => {
    const parent = createCommandRegistry();
    const layered = layeredCommandRegistry(parent);
    layered.register(command('session-only'));
    expect(parent.list().map((c) => c.name)).toEqual([]);
    expect(layered.get('session-only')?.name).toBe('session-only');
  });
});
