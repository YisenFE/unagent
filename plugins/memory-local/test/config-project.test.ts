import { HarnessError } from '@unagent/contracts';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveMemoryLocalConfig } from '../src/config.ts';
import { deriveProject, projectKeyForPath } from '../src/project.ts';
import { removeDir, tempDir } from './helpers.ts';

describe('resolveMemoryLocalConfig', () => {
  it('fills strict defaults', () => {
    const config = resolveMemoryLocalConfig({ dir: '/tmp/memory' });
    expect(config.dir).toBe('/tmp/memory');
    expect(config.mode).toBe('manual');
    expect(config.useMemories).toBe(true);
    expect(config.registerTools).toBe(true);
    expect(config.maxSectionChars).toBe(12_000);
    expect(config.summaryMaxChars).toBe(10_000);
    expect(config.userMaxChars).toBe(4_000);
    expect(config.projectMaxChars).toBe(7_000);
    expect(config.extraction.enabled).toBe(false);
    expect(config.scheduler.enabled).toBe(false);
    expect(config.redactSecrets).toBe(true);
    expect(config.maxSessionsPerTick).toBe(2);
    expect(config.maxRetries).toBe(3);
  });

  it('requires dir and rejects invalid values and unknown keys', () => {
    expect(() => resolveMemoryLocalConfig({})).toThrow(HarnessError);
    try {
      resolveMemoryLocalConfig({});
      throw new Error('expected throw');
    } catch (error) {
      expect(error).toBeInstanceOf(HarnessError);
      expect((error as HarnessError).code).toBe('config_invalid');
    }
    expect(() => resolveMemoryLocalConfig({ dir: '/m', mode: 'sometimes' })).toThrow(/mode/);
    expect(() => resolveMemoryLocalConfig({ dir: '/m', unknown: true })).toThrow(/unknown/);
    expect(() => resolveMemoryLocalConfig({ dir: '/m', extraction: { enabled: 'yes' } })).toThrow(/boolean/);
    expect(() => resolveMemoryLocalConfig({ dir: '/m', leaseMs: -1 })).toThrow(/>=/);
    expect(() => resolveMemoryLocalConfig({ dir: '/m', summaryMaxChars: 999 })).toThrow(/summaryMaxChars/);
    expect(() => resolveMemoryLocalConfig({ dir: '/m', summaryMaxChars: 100_001 })).toThrow(/summaryMaxChars/);
  });

  it('derives section caps from enlarged maxSectionChars unless explicit caps are supplied', () => {
    const enlarged = resolveMemoryLocalConfig({ dir: '/m', maxSectionChars: 30_000 });
    expect(enlarged.summaryMaxChars).toBe(10_000);
    expect(enlarged.userMaxChars).toBe(10_000);
    expect(enlarged.projectMaxChars).toBe(19_000);

    const explicit = resolveMemoryLocalConfig({
      dir: '/m',
      maxSectionChars: 30_000,
      userMaxChars: 1_234,
      projectMaxChars: 2_345,
      summaryMaxChars: 12_345,
    });
    expect(explicit.userMaxChars).toBe(1_234);
    expect(explicit.projectMaxChars).toBe(2_345);
    expect(explicit.summaryMaxChars).toBe(12_345);
  });
});

describe('project keys', () => {
  it('creates a stable short hash key', () => {
    const key = projectKeyForPath('/Users/example/repo');
    expect(key).toMatch(/^p_[a-f0-9]{16}$/);
    expect(projectKeyForPath('/Users/example/repo')).toBe(key);
    expect(projectKeyForPath('/Users/example/other')).not.toBe(key);
  });

  it('finds the git root upward and uses its realpath', async () => {
    const root = await tempDir('memory-project-');
    try {
      await mkdir(join(root, '.git'));
      const nested = join(root, 'packages', 'agent');
      await mkdir(nested, { recursive: true });
      await writeFile(join(root, '.git', 'config'), 'test');
      const canonicalRoot = await realpath(root);
      const project = await deriveProject(nested);
      expect(project.root).toBe(canonicalRoot);
      expect(project.projectName).toBe(canonicalRoot.split('/').pop());
      expect(project.projectKey).toBe(projectKeyForPath(canonicalRoot));
      expect(project.isGit).toBe(true);
    } finally {
      await removeDir(root);
    }
  });
});
