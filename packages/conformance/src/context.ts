import { deepStrictEqual } from 'node:assert/strict';
import type { ContextProvider, PluginEntry } from '@unagent/contracts';
import { FakeModel, callTool, echoTool, say } from '@unagent/testkit';
import { withRig, type ConformanceCase } from './support.ts';

/**
 * Cases every context@1 implementation must pass. `context` returns a fresh
 * plugin entry that provides `context`.
 */
export const contextConformance = (context: () => PluginEntry): ConformanceCase[] => {
  const options = (model: FakeModel) => ({ model, tools: [echoTool], plugins: [context()], replaces: ['context-default'] });
  const provider = (rig: { session: { scope: { get: (key: 'context') => ContextProvider } } }) => rig.session.scope.get('context');
  return [
    {
      name: 'is a pure function of the events',
      run: () => withRig(options(new FakeModel([callTool('echo', { text: 'x' }, 'c1'), say('done')])), async (rig) => {
        await rig.session.submit('go', 'test');
        await rig.session.whenIdle();
        const events = rig.session.log.events;
        const first = provider(rig).project(events);
        deepStrictEqual(provider(rig).project(events), first);
        deepStrictEqual(provider(rig).project(structuredClone([...events])), first);
      }),
    },
    {
      name: 'gives the same history for the log read back from the store',
      run: () => withRig(options(new FakeModel([say('hi')])), async (rig) => {
        await rig.session.submit('hello', 'test');
        await rig.session.whenIdle();
        await rig.session.log.flush();
        const stored = await (await rig.kernel.profile.get('store').open(rig.session.id)).load();
        deepStrictEqual(provider(rig).project(stored.events), provider(rig).project(rig.session.log.events));
      }),
    },
    {
      name: 'keeps a short conversation complete and in order',
      run: () => withRig(options(new FakeModel([callTool('echo', { text: 'x' }, 'c1'), say('done')])), async (rig) => {
        await rig.session.submit('go', 'test');
        await rig.session.whenIdle();
        deepStrictEqual(provider(rig).project(rig.session.log.events).map((message) => message.role), ['user', 'assistant', 'tool', 'assistant']);
      }),
    },
  ];
};
