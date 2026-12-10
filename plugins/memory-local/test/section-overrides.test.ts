import { afterEach, describe, expect, it } from 'vitest';
import { applySectionOverrides, resolveMemoryLocalConfig } from '../src/config.ts';
import { EntryStore } from '../src/entry-store.ts';
import { buildMemorySection } from '../src/section.ts';
import { SafeFs } from '../src/safe-fs.ts';
import { removeDir, tempDir } from './helpers.ts';

const configDir = '/tmp/memory-local-section-overrides';

const createConfig = () =>
  resolveMemoryLocalConfig({
    dir: configDir,
    registerTools: false,
    maxSectionChars: 9000,
    summaryMaxChars: 8000,
    extraction: { enabled: true, maxSourceChars: 12_345, timeoutMs: 60_000 },
    scheduler: { enabled: true, intervalMs: 60_000, runOnStart: true },
    redactSecrets: false,
  });

describe('applySectionOverrides', () => {
  it('returns the same config reference for undefined, null, and non-object raw values', () => {
    const config = createConfig();
    const rawValues = [undefined, null, 'off', 42, true, []];

    for (const raw of rawValues) {
      expect(applySectionOverrides(config, raw)).toBe(config);
    }
  });

  it('applies valid mode and useMemories overrides', () => {
    const config = createConfig();

    const off = applySectionOverrides(config, { mode: 'off' });
    expect(off.mode).toBe('off');
    expect(off.useMemories).toBe(config.useMemories);

    const disabled = applySectionOverrides(config, { useMemories: false });
    expect(disabled.useMemories).toBe(false);
    expect(disabled.mode).toBe(config.mode);
  });

  it('ignores invalid mode and non-boolean useMemories values', () => {
    const config = createConfig();

    const invalidMode = applySectionOverrides(config, { mode: 'sometimes' });
    expect(invalidMode.mode).toBe(config.mode);

    const numericMode = applySectionOverrides(config, { mode: 42 });
    expect(numericMode.mode).toBe(config.mode);

    for (const useMemories of ['yes', 1, null, undefined]) {
      const result = applySectionOverrides(config, { useMemories });
      expect(result.useMemories).toBe(config.useMemories);
    }
  });

  it('preserves unrelated process config fields while applying section overrides', () => {
    const config = createConfig();
    const result = applySectionOverrides(config, {
      mode: 'off',
      useMemories: false,
      maxSectionChars: 5000,
    });

    expect(result).toEqual({
      ...config,
      mode: 'off',
      useMemories: false,
      maxSectionChars: 5000,
      userMaxChars: 1666,
      projectMaxChars: 2334,
    });
    expect(result.dir).toBe(config.dir);
    expect(result.extraction).toBe(config.extraction);
    expect(result.consolidation).toBe(config.consolidation);
    expect(result.scheduler).toBe(config.scheduler);
  });

  const maxSectionCases = [
    { input: -100, maxSectionChars: 200, userMaxChars: 100, projectMaxChars: 100 },
    { input: 0, maxSectionChars: 200, userMaxChars: 100, projectMaxChars: 100 },
    { input: 199.4, maxSectionChars: 200, userMaxChars: 100, projectMaxChars: 100 },
    { input: 199.6, maxSectionChars: 200, userMaxChars: 100, projectMaxChars: 100 },
    { input: 200, maxSectionChars: 200, userMaxChars: 100, projectMaxChars: 100 },
    { input: 1234.6, maxSectionChars: 1235, userMaxChars: 411, projectMaxChars: 100 },
    { input: 5000.4, maxSectionChars: 5000, userMaxChars: 1666, projectMaxChars: 2334 },
    { input: 100_000, maxSectionChars: 100_000, userMaxChars: 33_333, projectMaxChars: 65_667 },
    { input: 100_000.6, maxSectionChars: 100_000, userMaxChars: 33_333, projectMaxChars: 65_667 },
    { input: 100_001, maxSectionChars: 100_000, userMaxChars: 33_333, projectMaxChars: 65_667 },
  ] as const;

  it.each(maxSectionCases)(
    'rounds, clamps, and derives caps for maxSectionChars $input',
    ({ input, maxSectionChars, userMaxChars, projectMaxChars }) => {
      const config = createConfig();
      const result = applySectionOverrides(config, { maxSectionChars: input });
      const resolver = resolveMemoryLocalConfig({ dir: config.dir, maxSectionChars });

      expect(result.maxSectionChars).toBe(maxSectionChars);
      expect(result.userMaxChars).toBe(userMaxChars);
      expect(result.projectMaxChars).toBe(projectMaxChars);
      expect(result.userMaxChars).toBe(resolver.userMaxChars);
      expect(result.projectMaxChars).toBe(resolver.projectMaxChars);
    },
  );

  it('ignores non-finite or non-number maxSectionChars overrides', () => {
    const config = createConfig();

    for (const maxSectionChars of [Number.NaN, Number.POSITIVE_INFINITY, '5000', null]) {
      const result = applySectionOverrides(config, { maxSectionChars });
      expect(result.maxSectionChars).toBe(config.maxSectionChars);
      expect(result.userMaxChars).toBe(config.userMaxChars);
      expect(result.projectMaxChars).toBe(config.projectMaxChars);
    }
  });
});

describe('buildMemorySection with overridden config', () => {
  const dirs: string[] = [];

  afterEach(async () => {
    await Promise.all(dirs.splice(0).map(removeDir));
  });

  it('returns null when applied overrides turn the section off or disable memories', async () => {
    const dataDir = await tempDir('memory-overrides-data-');
    const cwd = await tempDir('memory-overrides-cwd-');
    dirs.push(dataDir, cwd);

    const config = resolveMemoryLocalConfig({ dir: dataDir });
    const fs = await SafeFs.open(dataDir);
    const entries = new EntryStore(fs);

    const offConfig = applySectionOverrides(config, { mode: 'off' });
    await expect(buildMemorySection({ fs, entries, config: offConfig }, cwd)).resolves.toBeNull();

    const disabledConfig = applySectionOverrides(config, { useMemories: false });
    await expect(buildMemorySection({ fs, entries, config: disabledConfig }, cwd)).resolves.toBeNull();
  });
});
