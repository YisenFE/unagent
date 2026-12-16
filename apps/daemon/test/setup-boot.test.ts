import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { socketEndpoint } from '@unagent/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import { connectRaw } from '../../../test/support/daemon.ts';

const tempDirs: string[] = [];
const children: ChildProcess[] = [];
const entry = fileURLToPath(new URL('../src/main.ts', import.meta.url));
const missingKey = 'UNAGENT_SETUP_BOOT_MISSING_KEY';

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

afterEach(async () => {
  for (const child of children.splice(0)) {
    child.kill('SIGTERM');
  }
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const connectWithRetry = async (socketPath: string) => {
  const deadline = Date.now() + 15_000;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      return await connectRaw(socketPath);
    } catch (error) {
      lastError = error;
      await sleep(100);
    }
  }
  throw lastError ?? new Error(`timed out connecting to ${socketPath}`);
};

describe('setup boot fallback', () => {
  it('starts in setup mode when the selected model env credential is missing', async () => {
    const home = await mkdtemp(join(tmpdir(), 'unagent-setup-boot-'));
    tempDirs.push(home);
    await writeFile(
      join(home, 'settings.toml'),
      `[models.setup]\nbase_url = "https://api.deepseek.com"\nmodel = "deepseek-flash"\napi_key_env = "${missingKey}"\n\n[selected_model]\nname = "setup"\n`,
    );
    const socketPath = socketEndpoint(home);
    const env: NodeJS.ProcessEnv = { ...process.env, UNAGENT_HOME: home };
    delete env[missingKey];

    const child = spawn(process.execPath, [entry, '--socket', socketPath], {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    children.push(child);
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    let earlyExit: number | null = null;
    child.on('exit', (code) => {
      earlyExit = code;
    });

    let raw: Awaited<ReturnType<typeof connectRaw>>;
    try {
      raw = await connectWithRetry(socketPath);
    } catch (error) {
      throw new Error(
        `setup boot daemon did not listen: ${error instanceof Error ? error.message : String(error)}; exit=${earlyExit}; stdout=${stdout}; stderr=${stderr}`,
        { cause: error },
      );
    }
    try {
      const init = await raw.initialize();
      expect(init).toMatchObject({ setupRequired: true });
      const status = await raw.client.call('setup.status', {});
      expect(status).toMatchObject({ setupRequired: true, reason: 'invalid_model' });
      expect(earlyExit).toBeNull();
    } finally {
      raw.close();
      child.kill('SIGTERM');
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 5_000);
        child.on('exit', () => {
          clearTimeout(timer);
          resolve();
        });
      });
      const index = children.indexOf(child);
      if (index >= 0) children.splice(index, 1);
    }

    expect(stderr).toContain('model setup required');
  });
});
