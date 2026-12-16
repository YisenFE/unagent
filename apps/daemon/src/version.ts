import { readFile } from 'node:fs/promises';

/**
 * Release version of the `@unagent/cli` package this daemon is bundled with.
 *
 * The packaged daemon is `packages/cli/dist/daemon.mjs`, so `../package.json`
 * is the CLI manifest (npm always publishes package.json). In a source
 * checkout this file lives at `apps/daemon/src/version.ts`, so the CLI
 * manifest is three levels up under `packages/cli`. Anything else (daemon
 * unit tests, an unmarked checkout) reports `dev`, which the TUI never
 * auto-restarts over.
 */
export async function resolveCliVersion(): Promise<string> {
  const candidates = [
    new URL('../package.json', import.meta.url),
    new URL('../../../packages/cli/package.json', import.meta.url),
  ];
  for (const url of candidates) {
    try {
      const pkg = JSON.parse(await readFile(url, 'utf8')) as {
        name?: unknown;
        version?: unknown;
      };
      if (pkg.name === '@unagent/cli' && typeof pkg.version === 'string' && pkg.version) {
        return pkg.version;
      }
    } catch {
      // Try the next candidate.
    }
  }
  return 'dev';
}
