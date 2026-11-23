import { definePlugin, type ContextProvider, type JsonValue, type PluginEntry, type PluginEventSpec, type PluginRecoveryHook } from '@unagent/contracts';
import { defaultContext } from '@unagent/plugin-context-default';
import { FakeModel, MemorySessionStore, servicePlugin, testProfile } from '@unagent/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { appendPluginEvent, createKernel, type Kernel } from '../src/index.ts';

let kernel: Kernel | undefined;
afterEach(async () => {
  await kernel?.dispose();
  kernel = undefined;
});

const NOTE: PluginEventSpec = { name: 'notes/added', schema: { type: 'object' }, modelVisible: false, ignorable: true };

const eventPlugin = (name: string, events: PluginEventSpec[], recover?: PluginRecoveryHook): PluginEntry => ({
  plugin: definePlugin({ name, events, ...(recover === undefined ? {} : { recover }), resolveConfig: () => undefined, apply: () => undefined }),
});

/** Accepts objects with a numeric `n`; enough to tell valid from invalid payloads. */
const strictValidator = servicePlugin('validator', {
  validate: (_schema, value) => (typeof value === 'object' && value !== null && typeof (value as Record<string, JsonValue>).n === 'number' ? null : 'input must have a numeric n'),
});

const profile = (extra: PluginEntry[], store = new MemorySessionStore()) => {
  const { plugins } = testProfile({ model: new FakeModel(), store });
  return [...plugins.filter((entry) => entry.plugin.name !== 'test-validator'), strictValidator, ...extra];
};

describe('plugin events', () => {
  it('rejects bad declarations when the profile loads', async () => {
    const load = (events: PluginEventSpec[], name = 'notes') => createKernel({ plugins: profile([eventPlugin(name, events)]) });
    await expect(load([{ ...NOTE, name: 'tool/hacked' }], 'tool')).rejects.toThrow(/reserved prefix "tool\/"/);
    await expect(load([{ ...NOTE, name: 'other/added' }])).rejects.toThrow(/must start with "notes\/"/);
    await expect(load([{ ...NOTE, name: 'Notes' }])).rejects.toThrow(/"<plugin>\/<event>" in lowercase/);
    await expect(load([NOTE, NOTE])).rejects.toThrow(/declared by both notes and notes/);
    await expect(load([{ ...NOTE, modelVisible: true }])).rejects.toThrow(/model-visible, but the context plugin does not project it/);
  });

  it('accepts a model-visible event when the context plugin projects it', async () => {
    const context: ContextProvider = { ...defaultContext, projects: ['notes/added'] };
    const withContext = profile([eventPlugin('notes', [{ ...NOTE, modelVisible: true }])]).filter((entry) => entry.plugin.name !== 'context-default');
    kernel = await createKernel({ plugins: [...withContext, servicePlugin('context', context)] });
    expect(kernel.events.get('notes/added')?.plugin).toBe('notes');
  });

  it('appends only declared events with a valid payload, in an envelope that carries both flags', async () => {
    kernel = await createKernel({ plugins: profile([eventPlugin('notes', [NOTE])]) });
    const session = await kernel.sessions.create({ cwd: '/w' });
    const append = (plugin: string, name: string, payload: JsonValue) => appendPluginEvent(session.log, session.scope, kernel?.events ?? (undefined as never), plugin, name, payload);
    await expect(append('other', 'notes/added', { n: 1 })).rejects.toThrow(/plugin other did not declare event "notes\/added"/);
    await expect(append('notes', 'notes/missing', { n: 1 })).rejects.toThrow(/did not declare/);
    await expect(append('notes', 'notes/added', { n: 'x' })).rejects.toThrow(/does not match its schema: input must have a numeric n/);
    await append('notes', 'notes/added', { n: 1 });
    expect(session.log.events.at(-1)).toMatchObject({ type: 'plugin/event', plugin: 'notes', name: 'notes/added', payload: { n: 1 }, modelVisible: false, ignorable: true });
  });

  it('refuses to resume a log with a non-ignorable event from a plugin that is not loaded', async () => {
    const store = new MemorySessionStore();
    kernel = await createKernel({ plugins: profile([eventPlugin('notes', [{ ...NOTE, ignorable: false }])], store) });
    const session = await kernel.sessions.create({ cwd: '/w' });
    await appendPluginEvent(session.log, session.scope, kernel.events, 'notes', 'notes/added', { n: 1 });
    await session.log.flush();
    await kernel.dispose();
    kernel = await createKernel({ plugins: profile([], store) });
    await expect(kernel.sessions.resume(session.id)).rejects.toThrow(/event "notes\/added" from plugin notes, which is not loaded and not marked ignorable/);
  });

  it('resumes past ignorable events and runs recovery hooks, which may append only their own events', async () => {
    const store = new MemorySessionStore();
    kernel = await createKernel({ plugins: profile([eventPlugin('notes', [NOTE])], store) });
    const session = await kernel.sessions.create({ cwd: '/w' });
    await appendPluginEvent(session.log, session.scope, kernel.events, 'notes', 'notes/added', { n: 1 });
    await session.log.flush();
    await kernel.dispose();

    const seen: number[] = [];
    let foreign: unknown;
    const recover: PluginRecoveryHook = async ({ events, append }) => {
      seen.push(events.filter((event) => event.type === 'plugin/event').length);
      await append('notes/added', { n: 2 });
      foreign = await append('other/thing', { n: 3 }).catch((error: unknown) => error);
    };
    kernel = await createKernel({ plugins: profile([eventPlugin('notes', [NOTE], recover)], store) });
    const { session: resumed } = await kernel.sessions.resume(session.id);
    expect(seen).toEqual([1]);
    expect(resumed.log.events.filter((event) => event.type === 'plugin/event').map((event) => (event.type === 'plugin/event' ? event.payload : null))).toEqual([{ n: 1 }, { n: 2 }]);
    expect(String(foreign)).toMatch(/did not declare event "other\/thing"/);

    await kernel.dispose();
    kernel = await createKernel({ plugins: profile([], store) });
    await expect(kernel.sessions.resume(session.id)).resolves.toBeDefined();
  });
});
