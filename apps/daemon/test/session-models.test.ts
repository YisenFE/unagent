import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Scope } from '@unagent/kernel';
import { afterEach, describe, expect, it } from 'vitest';
import { createSessionModelResolver } from '../src/session-models.ts';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const writeSettings = async (dir: string, text: string): Promise<string> => {
  const file = join(dir, 'settings.toml');
  await writeFile(file, text, 'utf8');
  return file;
};

const singleModel = `[model]
base_url = "https://example.test"
model = "m"
api_key = "sk-test"
`;

describe('createSessionModelResolver', () => {
  it('lists the configured model and shadows the selected provider for a new session', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'unagent-models-'));
    dirs.push(dir);
    const file = await writeSettings(dir, singleModel);
    const resolve = createSessionModelResolver(file, dir);
    const scope = new Scope('root').fork('s1');

    const resolution = await resolve({ scope, isNew: true });

    expect(resolution?.defaultModel).toBe('default');
    expect(resolution?.directory.list().map((choice) => choice.name)).toEqual(['default']);
    expect(scope.ownsService('model')).toBe(true);
  });

  it('does not shadow model when resuming (isNew=false)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'unagent-models-'));
    dirs.push(dir);
    const file = await writeSettings(dir, singleModel);
    const resolve = createSessionModelResolver(file, dir);
    const scope = new Scope('root').fork('s1');

    const resolution = await resolve({ scope, isNew: false });

    expect(resolution?.directory.list().map((choice) => choice.name)).toEqual(['default']);
    expect(scope.ownsService('model')).toBe(false);
  });

  it('does not overwrite a model the composition already provided', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'unagent-models-'));
    dirs.push(dir);
    const file = await writeSettings(dir, singleModel);
    const resolve = createSessionModelResolver(file, dir);
    const root = new Scope('root');
    root.provide('model', { id: 'composition-model' } as never);
    const scope = root.fork('s1');
    // The child does not own model; simulate a composition plugin providing it in-scope.
    scope.provide('model', { id: 'child-composition' } as never);

    await resolve({ scope, isNew: true });

    expect(scope.tryGet('model')?.id).toBe('child-composition');
  });

  it('re-reads the file per session so newly added models appear', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'unagent-models-'));
    dirs.push(dir);
    const file = await writeSettings(dir, singleModel);
    const resolve = createSessionModelResolver(file, dir);

    const first = await resolve({ scope: new Scope('root').fork('a'), isNew: false });
    expect(first?.directory.list().map((c) => c.name)).toEqual(['default']);

    await writeFile(
      file,
      `[models.alpha]
base_url = "https://a.example"
model = "alpha"
api_key = "sk-a"

[models.beta]
base_url = "https://b.example"
model = "beta"
api_key = "sk-b"

[selected_model]
name = "alpha"
`,
      'utf8',
    );

    const secondScope = new Scope('root').fork('b');
    const second = await resolve({ scope: secondScope, isNew: true });
    expect(second?.defaultModel).toBe('alpha');
    expect(second?.directory.list().map((c) => c.name).sort()).toEqual(['alpha', 'beta']);
    expect(secondScope.ownsService('model')).toBe(true);
  });
});
