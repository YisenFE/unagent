#!/usr/bin/env node
// Cross-platform launcher for the packaged unAgent CLI.
//
// The interactive TUI is the native Rust/Ratatui binary shipped under
// vendor/<platform>-<arch>/. The daemon is the bundled Node entry in dist/.
// This shim picks the right binary, tells the Rust bootstrap where the bundled
// daemon lives, and forwards signals/exit codes.

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const packageRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const platform = process.platform;
const arch = process.arch;
const exeName = platform === 'win32' ? 'unagent-tui.exe' : 'unagent-tui';

const vendorBinary = join(packageRoot, 'vendor', platform + '-' + arch, exeName);
const binary = process.env.UNAGENT_TUI_BIN || (existsSync(vendorBinary) ? vendorBinary : undefined);

if (!binary) {
  const hint = 'no native TUI binary for ' + platform + '/' + arch + ' (looked in ' + vendorBinary + '). ' +
  'This local package only ships the platform it was built on; set UNAGENT_TUI_BIN to a built binary.';
  console.error('unagent: ' + hint);
  process.exit(1);
}

const daemonEntry = join(packageRoot, 'dist', 'daemon.mjs');
const env = { ...process.env };
if (existsSync(daemonEntry) && !env.UNAGENT_DAEMON_ENTRY) {
  env.UNAGENT_DAEMON_ENTRY = daemonEntry;
}

const child = spawn(binary, process.argv.slice(2), { stdio: 'inherit', env });

const forward = (signal) => {
  try { child.kill(signal); } catch { /* already gone */ }
};
process.on('SIGINT', () => forward('SIGINT'));
process.on('SIGTERM', () => forward('SIGTERM'));

child.on('error', (error) => {
  console.error('unagent: failed to launch TUI: ' + (error?.message ?? error));
  process.exit(1);
});
child.on('exit', (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 0);
});
