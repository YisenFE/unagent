// Build the CLI artifact and pack a self-contained npm tarball WITHOUT
// publishing. Steps: bundle daemon.mjs (+ child.mjs + launcher), copy the
// native TUI binary into vendor/, then `npm pack` in packages/cli.
//
// Usage:
//   pnpm cli:pack
//
// The Rust binary is taken from apps/tui-rs/target/release when present,
// otherwise target/debug (with a warning). Build a fresh release first with:
//   cargo build --release --manifest-path apps/tui-rs/Cargo.toml

import { spawnSync } from 'node:child_process';
import { readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cliDir = join(root, 'packages', 'cli');

const run = (command: string, args: string[], options: { cwd?: string } = {}): void => {
  const result = spawnSync(command, args, {
    cwd: options.cwd ?? root,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  if (result.status !== 0) process.exit(result.status ?? 1);
};

// 1. Bundle the daemon/staged launcher and stage the native binary.
run(process.execPath, [join(cliDir, 'scripts', 'build.ts')]);

// 2. Pack (skip the prepack rebuild; step 1 already built everything).
run('npm', ['pack', '--ignore-scripts'], { cwd: cliDir });

// 3. Locate the newest tarball.
const tgz = readdirSync(cliDir)
  .filter((file) => file.endsWith('.tgz'))
  .map((file) => ({ file, mtime: statSync(join(cliDir, file)).mtimeMs }))
  .sort((a, b) => b.mtime - a.mtime)[0]?.file;

if (!tgz) {
  console.error('cli-pack: no .tgz produced');
  process.exit(1);
}

const tgzPath = join(cliDir, tgz);
console.log('\n[cli-pack] tarball ready: ' + tgzPath);
console.log('[cli-pack] install globally:  npm install -g ' + tgzPath);
console.log('[cli-pack] try from another dir: cd /tmp && unagent --help');
console.log('[cli-pack] uninstall:        npm uninstall -g @unagent/cli');
