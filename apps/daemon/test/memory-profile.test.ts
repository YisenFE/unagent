import { resolveMemoryLocalConfig } from '@unagent/plugin-memory-local';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { memoryProfileConfig } from '../src/profile.ts';
import { DEFAULT_MEMORY_SETTINGS, type MemorySettings } from '../src/memory-settings.ts';
import type { Settings } from '../src/settings.ts';

const settingsWithMemory = (memory: MemorySettings): Settings => ({ memory }) as Settings;

describe('daemon memory profile mapping', () => {
  it('maps summary budget and turns either memory phase switch into scheduler enablement', () => {
    const memory: MemorySettings = {
      ...DEFAULT_MEMORY_SETTINGS,
      maxSectionChars: 24_000,
      extraction: { ...DEFAULT_MEMORY_SETTINGS.extraction, enabled: false },
      consolidation: { ...DEFAULT_MEMORY_SETTINGS.consolidation, enabled: true, summaryMaxChars: 22_222 },
    };
    const raw = memoryProfileConfig('/tmp/unagent-daemon', settingsWithMemory(memory));
    expect(raw.dir).toBe(join('/tmp/unagent-daemon', 'memory'));
    expect(raw.summaryMaxChars).toBe(22_222);
    expect(raw.extraction.minConfidence).toBe(0.55);
    expect(raw.userMaxChars).toBe(8_000);
    expect(raw.projectMaxChars).toBe(15_000);
    expect(raw.scheduler.enabled).toBe(true);

    const resolved = resolveMemoryLocalConfig(raw);
    expect(resolved.summaryMaxChars).toBe(22_222);
    expect(resolved.extraction.minConfidence).toBe(0.55);
    expect(resolved.scheduler.enabled).toBe(true);
    expect(resolved.userMaxChars).toBe(8_000);
    expect(resolved.projectMaxChars).toBe(15_000);
  });

  it.each([
    [false, false, false],
    [true, false, true],
    [false, true, true],
    [true, true, true],
  ])('maps extraction.enabled=%s and consolidation.enabled=%s to scheduler.enabled=%s', (extractionEnabled, consolidationEnabled, expected) => {
    const memory: MemorySettings = {
      ...DEFAULT_MEMORY_SETTINGS,
      extraction: { ...DEFAULT_MEMORY_SETTINGS.extraction, enabled: extractionEnabled },
      consolidation: { ...DEFAULT_MEMORY_SETTINGS.consolidation, enabled: consolidationEnabled },
    };
    expect(memoryProfileConfig('/data', settingsWithMemory(memory)).scheduler.enabled).toBe(expected);
  });
});
