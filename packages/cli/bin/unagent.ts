#!/usr/bin/env node
// Cross-platform launcher for the packaged npm CLI.
//
// The interactive TUI is the native Rust binary shipped under
// vendor/<platform>-<arch>/; the Node daemon is the bundled ESM entry in
// dist/daemon.mjs. This shim selects the right binary, points the TUI at the
// bundled daemon, and forwards stdio/signals/exit codes. It is authored in
// TypeScript and bundled to dist/unagent.mjs by scripts/build.ts.

import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const packageRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const platform = process.platform;
const arch = process.arch;
const exeName = platform === 'win32' ? 'unagent-tui.exe' : 'unagent-tui';
const platformPackage = `@unagent/cli-${platform}-${arch}`;
const vendorBinary = join(packageRoot, 'vendor', `${platform}-${arch}`, exeName);

// Published installs get the native binary from the matching optional
// platform package (e.g. @unagent/cli-darwin-arm64). Local self-contained
// tarballs fall back to vendor/<platform>-<arch>/.
function resolvePlatformPackageBinary(): string | undefined {
  try {
    const require = createRequire(import.meta.url);
    const packageJson = require.resolve(platformPackage + '/package.json');
    const candidate = join(dirname(packageJson), 'bin', exeName);
    return existsSync(candidate) ? candidate : undefined;
  } catch {
    return undefined;
  }
}

const binary =
  process.env.UNAGENT_TUI_BIN ||
  resolvePlatformPackageBinary() ||
  (existsSync(vendorBinary) ? vendorBinary : undefined);

if (!binary) {
  const hint =
    'no native TUI binary for ' + platform + '/' + arch + '. Install the optional ' +
    platformPackage + ' package, or set UNAGENT_TUI_BIN to a built binary. ' +
    '(looked for the platform package and ' + vendorBinary + ')';
  console.error('unagent: ' + hint);
  process.exit(1);
}

const daemonEntry = join(packageRoot, 'dist', 'daemon.mjs');
const env = { ...process.env };
if (existsSync(daemonEntry) && env.UNAGENT_DAEMON_ENTRY === undefined) {
  env.UNAGENT_DAEMON_ENTRY = daemonEntry;
}

const child: ChildProcess = spawn(binary, process.argv.slice(2), { stdio: 'inherit', env });

const forward = (signal: NodeJS.Signals): void => {
  try {
    child.kill(signal);
  } catch {
    // already gone
  }
};
process.on('SIGINT', () => forward('SIGINT'));
process.on('SIGTERM', () => forward('SIGTERM'));

child.on('error', (error) => {
  console.error('unagent: failed to launch TUI: ' + (error?.message ?? String(error)));
  process.exit(1);
});

child.on('exit', (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 0);
});
