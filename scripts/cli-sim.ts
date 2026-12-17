// One-command local simulation of the published npm experience, WITHOUT
// touching your global npm prefix:
//   1. build + pack the CLI tarball (delegates to scripts/cli-pack.ts)
//   2. install it into a fresh temp prefix with `npm install -g --prefix`
//   3. run `<prefix>/bin/unagent --help` from a different cwd
//
// The temp prefix is kept on disk so you can launch the real interactive TUI
// from it. Printed at the end is its bin path and a cleanup command.

import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cliDir = join(root, 'packages', 'cli');

const run = (command: string, args: string[], options: { cwd?: string } = {}): void => {
  const result = spawnSync(command, args, {
    stdio: 'inherit',
    shell: process.platform === 'win32',
    ...options,
  });
  if (result.status !== 0) process.exit(result.status ?? 1);
};

// 1. Build + pack.
run(process.execPath, [join(root, 'scripts', 'cli-pack.ts')]);

const tgz = readdirSync(cliDir)
  .filter((file) => file.endsWith('.tgz'))
  .map((file) => ({ file, mtime: statSync(join(cliDir, file)).mtimeMs }))
  .sort((a, b) => b.mtime - a.mtime)[0]?.file;
if (!tgz) {
  console.error('cli-sim: no tarball found');
  process.exit(1);
}
const tgzPath = join(cliDir, tgz);

// 2. Install into an isolated temp global prefix.
const prefix = mkdtempSync(join(tmpdir(), 'unagent-cli-sim-'));
run('npm', ['install', '-g', '--prefix', prefix, tgzPath], { cwd: root });

// npm's --prefix layout differs by platform: on POSIX the bin shim is in
// <prefix>/bin, while on Windows the .cmd shim sits directly in <prefix>.
const binPath =
  process.platform === 'win32' ? join(prefix, 'unagent.cmd') : join(prefix, 'bin', 'unagent');

// 3. Smoke-test --help from a different directory.
console.log('\n[cli-sim] running installed unagent --help from ' + tmpdir());
run(binPath, ['--help'], { cwd: tmpdir() });

console.log('\n[cli-sim] OK. Isolated install kept at: ' + prefix);
console.log('[cli-sim] Launch the interactive TUI with: ' + binPath);
console.log('[cli-sim] Remove it with: rm -rf ' + prefix);
console.log('[cli-sim] (First run needs a model key in ~/.unAgent/settings.toml.)');
