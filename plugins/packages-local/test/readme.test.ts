import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { scanPackage } from '../src/index.ts';

describe('README excerpt', () => {
  it('keeps the first prose paragraphs as plain text and skips badges, lists and later sections', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'unagent-readme-'));
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'README.md'), [
      '# Toolkit', '', '[![CI](https://x/badge.svg)](https://x)', '', 'A **collection** of [review](https://x) agents.', '',
      '- item one', '- item two', '', '**Analyzes:** comments', '', 'Use them for `pull requests`.', '', '## Install', '', 'Run npm.',
    ].join('\n'));
    expect((await scanPackage(dir, 'toolkit')).readme).toBe('A collection of review agents. Use them for pull requests.');
  });
});
