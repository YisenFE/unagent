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
import { parseArgs } from 'node:util';
import { runDaemonCommand } from '../src/daemon-control.ts';

const packageRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const daemonEntry = join(packageRoot, 'dist', 'daemon.mjs');
const env = { ...process.env };
if (existsSync(daemonEntry) && env.UNAGENT_DAEMON_ENTRY === undefined) {
  env.UNAGENT_DAEMON_ENTRY = daemonEntry;
}

const daemonUsage = `usage:
  unagent daemon stop [--force] [--socket <path>] [--data-dir <path>]
  unagent daemon restart [--force] [--socket <path>] [--data-dir <path>]

stop asks the daemon to shut down gracefully. Attached clients prevent stop
unless --force is set; active turns always prevent shutdown. restart stops a
running daemon when needed and starts the current CLI's daemon entry again.
`;

const runDaemonCli = async (argv: string[]): Promise<number> => {
  const action = argv[0];
  if (action === '-h' || action === '--help') {
    console.log(daemonUsage);
    return 0;
  }
  if (action !== 'stop' && action !== 'restart') {
    console.error(daemonUsage);
    return 2;
  }
  if (argv.slice(1).some((arg) => arg === '-h' || arg === '--help')) {
    console.log(daemonUsage);
    return 0;
  }
  try {
    const { values } = parseArgs({
      args: argv.slice(1),
      allowPositionals: false,
      options: {
        force: { type: 'boolean' },
        socket: { type: 'string' },
        'data-dir': { type: 'string' },
      },
    });
    return await runDaemonCommand(action, {
      ...(values.force === true ? { force: true } : {}),
      ...(values.socket === undefined ? {} : { socket: values.socket }),
      ...(values['data-dir'] === undefined ? {} : { dataDir: values['data-dir'] }),
    }, { env });
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? String(error.code) : '';
    if (code.startsWith('ERR_PARSE_ARGS_')) {
      console.error(`unagent: invalid daemon arguments: ${error instanceof Error ? error.message : String(error)}`);
      console.error(daemonUsage);
      return 2;
    }
    console.error(`unagent: daemon control failed: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
};

if (process.argv[2] === 'daemon') {
  const code = await runDaemonCli(process.argv.slice(3));
  process.exit(code);
} else {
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
}
