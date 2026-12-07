#!/usr/bin/env node
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { asSessionId } from '@unagent/contracts';
import { computeBuildId, defaultSocketPath, unagentHome } from '@unagent/protocol';
import { TuiApp } from './app.ts';
import { CLI_USAGE, parseTuiArgs } from './args.ts';
import { ensureDaemon, type LaunchResult } from './daemon-launcher.ts';
import { launchRatatui } from './ratatui-launcher.ts';
import { fetchSessionSummaries, pickSession } from './session-picker.ts';

let values: ReturnType<typeof parseTuiArgs>;
try {
  values = parseTuiArgs(process.argv.slice(2));
} catch (error) {
  console.error(`unagent: ${error instanceof Error ? error.message : String(error)}\n`);
  console.error(CLI_USAGE);
  process.exit(2);
}
if (values.help) {
  console.log(CLI_USAGE);
  process.exit(0);
}

const home = unagentHome();
const socketPath = resolve(values.socket ?? defaultSocketPath(home));

const report = (result: LaunchResult, logPath: string): void => {
  if (result.status === 'started') console.error(`unagent: started daemon (pid ${result.pid}), log: ${logPath}`);
  if (result.status === 'restarted') {
    const interrupted = result.interrupted > 0 ? `; ${result.interrupted} running turn(s) were interrupted and can be resumed` : '';
    console.error(`unagent: restarted daemon (pid ${result.pid}) because ${result.reasons.join('; ')}${interrupted}`);
  }
  if (result.status === 'stale') {
    console.error(`unagent: warning: kept the old daemon (${result.reasons.join('; ')}); ${result.activeTurns} running turn(s), ${result.attachedClients} attached client(s)`);
  }
};

const askYesNo = async (question: string): Promise<boolean> => {
  if (process.stdin.isTTY !== true) return false;
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    const answer = await rl.question(question);
    return /^y(es)?$/i.test(answer.trim());
  } finally {
    rl.close();
  }
};

/** Asks on the terminal; without one (pipes, scripts) running turns are never interrupted. */
const confirmInterrupt = (activeTurns: number, reasons: string[]): Promise<boolean> =>
  askYesNo(`unagent: the daemon must restart (${reasons.join('; ')}), but ${activeTurns} turn(s) are still running. Interrupt them and restart now? [y/N] `);

/** A second launcher must not silently kick an already-open TUI. */
const confirmAttachedClients = (attachedClients: number, reasons: string[]): Promise<boolean> =>
  askYesNo(`unagent: the daemon must restart (${reasons.join('; ')}), but ${attachedClients} other client(s) are attached and will reconnect. Restart now? [y/N] `);

if (!values.noDaemon) {
  const logPath = join(home, 'daemon.log');
  try {
    const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));
    const result = await ensureDaemon({
      socketPath,
      logPath,
      entry: fileURLToPath(import.meta.resolve('@unagent/daemon/main')),
      args: ['--socket', socketPath],
      build: await computeBuildId(repoRoot),
      confirmInterrupt,
      confirmAttachedClients,
      onProgress: (message) => console.error(`unagent: ${message}`),
    });
    report(result, logPath);
  } catch (error) {
    console.error(`unagent: could not start the daemon\n${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}

// pnpm runs scripts from the repo root; INIT_CWD is where the user typed the command.
const cwd = resolve(values.cwd ?? process.env.INIT_CWD ?? process.cwd());
let sessionId = values.session === undefined ? undefined : asSessionId(values.session);

if (values.pickSession) {
  let summaries;
  try {
    summaries = await fetchSessionSummaries(socketPath);
  } catch (error) {
    console.error(`unagent: could not list sessions\n${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
  const interactivePicker = process.stdin.isTTY === true && process.stdout.isTTY === true && !values.plain;
  if (!interactivePicker) {
    // Pipes/CI cannot show the picker: print the list and ask for an explicit id.
    if (summaries.length === 0) console.error('unagent: no past sessions on this daemon');
    for (const session of summaries) {
      console.log(`${session.id}  ${new Date(session.updatedAt).toISOString()}  ${session.preview ?? ''}${session.cwd === undefined ? '' : `  (${session.cwd})`}`);
    }
    console.error('usage: unagent resume <session-id>');
    process.exit(1);
  }
  const picked = await pickSession({ sessions: summaries, cwd, input: process.stdin, output: process.stdout });
  if (picked === null) process.exit(0);
  sessionId = picked;
}

if (values.ui === 'ratatui') {
  const exitCode = await launchRatatui({
    socketPath,
    cwd,
    ...(sessionId === undefined ? {} : { sessionId }),
    pickSession: values.pickSession,
  });
  process.exit(exitCode);
}

const app = new TuiApp({
  socketPath,
  cwd,
  ...(sessionId === undefined ? {} : { sessionId }),
  input: process.stdin,
  output: process.stdout,
  ...(values.plain ? { interactive: false } : {}),
});
// Raw mode delivers Ctrl-C as a key; this handler only fires in plain (piped) mode.
process.on('SIGINT', () => void app.interrupts.handle());
// Always give the terminal back (cooked mode, visible cursor) even on an unexpected exit.
process.on('exit', () => app.close());
await app.start();
await app.closed;
process.exit(0);
