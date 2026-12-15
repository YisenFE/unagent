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

const packageRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const platform = process.platform;
const arch = process.arch;
const exeName = platform === 'win32' ? 'unagent-tui.exe' : 'unagent-tui';
// The fat npm package bundles every supported platform under
// vendor/<platform>-<arch>/; the CI release job populates all of them.
const vendorBinary = join(packageRoot, 'vendor', `${platform}-${arch}`, exeName);
const binary = process.env.UNAGENT_TUI_BIN || (existsSync(vendorBinary) ? vendorBinary : undefined);

if (!binary) {
  const hint = 'no native TUI binary for ' + platform + '/' + arch + ' (looked in ' + vendorBinary + '). '
    + 'This package may not include this platform yet; set UNAGENT_TUI_BIN to a built binary.';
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
