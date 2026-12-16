import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveCliVersion } from '../src/version.ts';

const here = dirname(fileURLToPath(import.meta.url));

describe('resolveCliVersion', () => {
  it('reads the @unagent/cli release version from the checkout', async () => {
    const cliPkg = JSON.parse(
      await readFile(resolve(here, '../../../packages/cli/package.json'), 'utf8'),
    ) as { version: string };
    await expect(resolveCliVersion()).resolves.toBe(cliPkg.version);
  });
});
