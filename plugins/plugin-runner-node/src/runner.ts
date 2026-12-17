import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  HarnessError,
  type JsonValue,
  type PluginRunner,
  type RunnerToolSpec,
  type RunningPlugin,
  type ScriptOutcome,
  type ScriptRun,
  type StoredPluginKind,
  type ToolResult,
  type TurnHandle,
  type TurnOutcome,
} from '@unagent/contracts';

export interface RunnerLimits {
  /** V8 old-space limit of the plugin process, in MB. */
  memoryMb: number;
  /** How long loading may take before the process is killed. */
  startTimeoutMs: number;
  /** How long one tool call may take before it fails (the process keeps running). */
  callTimeoutMs: number;
}

export const DEFAULT_LIMITS: RunnerLimits = { memoryMb: 256, startTimeoutMs: 10_000, callTimeoutMs: 120_000 };

// In a source checkout the child is TypeScript (run directly by Node's type
// stripping); the bundled CLI ships it as dist/child.mjs. Resolve whichever is
// present next to this module.
const childDir = dirname(fileURLToPath(import.meta.url));
const CHILD = realpathSync(existsSync(join(childDir, 'child.ts')) ? join(childDir, 'child.ts') : join(childDir, 'child.mjs'));
const SANDBOX_EXEC = '/usr/bin/sandbox-exec';

/** No network, no writes except /dev/null, reads allowed (Node's permission model narrows reads to the child script). */
const SEATBELT = [
  '(version 1)', '(deny default)', '(allow process-exec process-fork)', '(allow sysctl-read)', '(allow mach-lookup)',
  '(allow file-read*)', '(allow file-write* (literal "/dev/null"))',
].join('');

const findOnPath = (name: string): string | null => {
  for (const dir of (process.env.PATH ?? '').split(process.platform === 'win32' ? ';' : ':'))
    if (dir !== '' && existsSync(join(dir, name))) return join(dir, name);
  return null;
};

/**
 * The Permission Model flag changed name when it stabilized:
 * `--permission` is accepted from Node 22.13 / 23.5 onward; Node 20 uses the
 * experimental `--experimental-permission` (the model landed in 20.0); Node 18
 * has no Permission Model at all and returns null so callers rely on the OS
 * sandbox.
 */
export const permissionFlag = (nodeVersion: string = process.versions.node): string | null => {
  const [majorRaw = '0', minorRaw = '0'] = nodeVersion.split('.');
  const major = Number.parseInt(majorRaw, 10);
  const minor = Number.parseInt(minorRaw, 10);
  if (Number.isNaN(major)) return '--permission';
  if (major >= 24) return '--permission';
  if (major === 23) return minor >= 5 ? '--permission' : '--experimental-permission';
  if (major === 22) return minor >= 13 ? '--permission' : '--experimental-permission';
  if (major === 20) return '--experimental-permission';
  return null;
};

/** The command that starts the child under the OS sandbox and the Node permission model; throws when no OS sandbox exists. */
export const launchArgs = (limits: RunnerLimits, platform: NodeJS.Platform = process.platform): { file: string; args: string[] } => {
  const permission = permissionFlag();
  const node = [
    process.execPath,
    ...(permission === null ? [] : [permission, `--allow-fs-read=${CHILD}`]),
    `--max-old-space-size=${limits.memoryMb}`,
    '--disallow-code-generation-from-strings',
    CHILD,
  ];
  if (platform === 'darwin' && existsSync(SANDBOX_EXEC)) return { file: SANDBOX_EXEC, args: ['-p', SEATBELT, ...node] };
  const bwrap = platform === 'linux' ? findOnPath('bwrap') : null;
  if (bwrap !== null) {
    return { file: bwrap, args: ['--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--unshare-all', '--die-with-parent', '--new-session', ...node] };
  }
  if (platform === 'win32' && process.arch === 'x64') {
    // Windows has no seatbelt/bwrap wrapper, so the Node permission model is
    // the only isolation. Node 18 lacks it: refuse rather than run unsandboxed.
    if (permission === null) {
      throw new HarnessError('config_invalid', 'model-written plugins on Windows require Node.js 20 or newer (the Node Permission Model is unavailable on Node 18)');
    }
    // The permission model (plus allow-fs-read) confines the child; the POSIX
    // OS-sandbox wrappers have no Windows port.
    return { file: process.execPath, args: node.slice(1) };
  }
  throw new HarnessError('config_invalid', `model-written plugins need an OS sandbox (sandbox-exec on macOS, bubblewrap on Linux); none is available on ${platform}`);
};

type ChildMessage =
  | { type: 'ready' }
  | { type: 'loaded'; tools: RunnerToolSpec[] }
  | { type: 'load-failed'; error: string }
  | { type: 'result'; id: number; result: ToolResult }
  | { type: 'turn-op'; id: number; opId: number; op: 'history' | 'callModel' | 'runTool'; arg?: string }
  | { type: 'turn-done'; id: number; outcome?: TurnOutcome; error?: string };

const failed = (message: string): ToolResult => ({ status: 'error', code: 'failed', message });

/** One plugin process: requests by id, answers routed back; a dead process fails everything still open. */
class PluginProcess implements RunningPlugin {
  tools: RunnerToolSpec[] = [];
  private readonly child: ChildProcess;
  private readonly label: string;
  private readonly limits: RunnerLimits;
  private nextId = 0;
  private readonly calls = new Map<number, (result: ToolResult) => void>();
  private readonly turns = new Map<number, { handle: TurnHandle; resolve: (outcome: TurnOutcome) => void }>();
  private exited: string | null = null;

  constructor(child: ChildProcess, label: string, limits: RunnerLimits) {
    this.child = child;
    this.label = label;
    this.limits = limits;
    child.on('message', (message) => this.onMessage(message as ChildMessage));
    child.on('exit', (code, signal) => this.onExit(`plugin ${label} stopped (${signal ?? `exit ${code}`})`));
  }

  /** Sends the source and waits for the child to report its tools. */
  load(source: string, kind: StoredPluginKind): Promise<void> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.child.kill('SIGKILL');
        reject(new HarnessError('contract_violation', `plugin ${this.label} did not load within ${this.limits.startTimeoutMs} ms`));
      }, this.limits.startTimeoutMs);
      const onMessage = (message: ChildMessage): void => {
        if (message.type === 'ready') this.child.send({ type: 'load', source, kind });
        else if (message.type === 'loaded' || message.type === 'load-failed') {
          clearTimeout(timer);
          this.child.off('message', onMessage);
          if (message.type === 'loaded') {
            this.tools = message.tools;
            resolve();
          } else {
            this.child.kill('SIGKILL');
            reject(new HarnessError('contract_violation', `plugin ${this.label} does not load: ${message.error}`));
          }
        }
      };
      this.child.on('message', onMessage);
      this.child.once('exit', () => {
        clearTimeout(timer);
        reject(new HarnessError('contract_violation', `plugin ${this.label} exited while loading`));
      });
    });
  }

  callTool(name: string, input: JsonValue, signal: AbortSignal): Promise<ToolResult> {
    if (this.exited !== null) return Promise.resolve(failed(this.exited));
    const id = (this.nextId += 1);
    return new Promise((resolve) => {
      const timer = setTimeout(() => finish(failed(`plugin tool ${name} took longer than ${this.limits.callTimeoutMs} ms`)), this.limits.callTimeoutMs);
      const onAbort = (): void => {
        this.send({ type: 'abort', id });
        finish({ status: 'error', code: 'interrupted', message: 'interrupted' });
      };
      const finish = (result: ToolResult): void => {
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        if (this.calls.delete(id)) resolve(result);
      };
      this.calls.set(id, finish);
      signal.addEventListener('abort', onAbort, { once: true });
      this.send({ type: 'call', id, name, input });
    });
  }

  runTurn(turn: TurnHandle): Promise<TurnOutcome> {
    if (this.exited !== null) return Promise.resolve({ status: 'failed', error: this.exited });
    const id = (this.nextId += 1);
    return new Promise((resolve) => {
      const onAbort = (): void => this.send({ type: 'abort', id });
      turn.signal.addEventListener('abort', onAbort, { once: true });
      this.turns.set(id, {
        handle: turn,
        resolve: (outcome) => {
          turn.signal.removeEventListener('abort', onAbort);
          resolve(outcome);
        },
      });
      // Only a defined cap travels: an absent field keeps older child handles
      // on the loop's own config bound; null is an explicit unlimited cap.
      this.send({
        type: 'turn',
        id,
        turnId: turn.turnId,
        ...(turn.maxSteps === undefined ? {} : { maxSteps: turn.maxSteps }),
      });
    });
  }

  async close(): Promise<void> {
    if (this.exited === null) this.child.kill('SIGKILL');
    this.onExit(`plugin ${this.label} was unloaded`);
  }

  private send(message: object): void {
    if (this.exited === null && this.child.connected) this.child.send(message);
  }

  private onMessage(message: ChildMessage): void {
    if (message.type === 'result') this.calls.get(message.id)?.(message.result);
    else if (message.type === 'turn-done') {
      const turn = this.turns.get(message.id);
      this.turns.delete(message.id);
      turn?.resolve(message.outcome ?? { status: 'failed', error: message.error ?? 'plugin loop failed' });
    } else if (message.type === 'turn-op') void this.turnOp(message);
  }

  /** Runs one TurnHandle call for the child; the kernel's handle keeps every invariant. */
  private async turnOp(message: Extract<ChildMessage, { type: 'turn-op' }>): Promise<void> {
    const turn = this.turns.get(message.id);
    try {
      if (turn === undefined) throw new Error('the turn has ended');
      const { handle } = turn;
      const value = message.op === 'history' ? await handle.history()
        : message.op === 'callModel' ? await handle.callModel()
          : await handle.runTool(String(message.arg) as Parameters<TurnHandle['runTool']>[0]);
      this.send({ type: 'turn-op-result', opId: message.opId, value });
    } catch (error) {
      this.send({ type: 'turn-op-result', opId: message.opId, error: error instanceof Error ? error.message : String(error) });
    }
  }

  private onExit(reason: string): void {
    if (this.exited !== null) return;
    this.exited = reason;
    for (const finish of [...this.calls.values()]) finish(failed(reason));
    for (const turn of [...this.turns.values()]) turn.resolve({ status: 'failed', error: reason });
    this.turns.clear();
  }
}

/** Only PATH-free basics reach the child; API keys and other secrets in the daemon's environment do not. */
const spawnChild = (limits: RunnerLimits): ChildProcess => {
  const { file, args } = launchArgs(limits);
  const child = spawn(file, args, {
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    env: { NODE_OPTIONS: '' },
    serialization: 'advanced',
    windowsHide: true,
  });
  child.stderr?.resume();
  return child;
};

type ScriptMessage =
  | { type: 'ready' }
  | { type: 'script-call'; id: number; name: string; args: JsonValue }
  | { type: 'script-done'; value?: JsonValue; error?: string };

/** Runs one call of the script through `onCall` and sends the result back; a thrown error becomes a failed result. */
const answerCall = (child: ChildProcess, run: ScriptRun, message: Extract<ScriptMessage, { type: 'script-call' }>): void => {
  const reply = (result: ToolResult): void => {
    if (child.connected) child.send({ type: 'script-call-result', id: message.id, result });
  };
  run.onCall(message.name, message.args).then(reply, (error: unknown) => reply(failed(error instanceof Error ? error.message : String(error))));
};

/**
 * One script in its own process, run to completion. Its calls are answered
 * by `onCall`; an abort tells the script, then kills the process after a
 * short grace so a script that ignores its signal still stops.
 */
const runScriptProcess = (limits: RunnerLimits, run: ScriptRun): Promise<ScriptOutcome> => new Promise((resolve) => {
  const child = spawnChild(limits);
  let done = false;
  let killTimer: NodeJS.Timeout | undefined;
  const finish = (outcome: ScriptOutcome): void => {
    if (done) return;
    done = true;
    clearTimeout(killTimer);
    run.signal.removeEventListener('abort', onAbort);
    child.kill('SIGKILL');
    resolve(outcome);
  };
  const onAbort = (): void => {
    if (child.connected) child.send({ type: 'script-abort' });
    killTimer = setTimeout(() => finish({ status: 'error', message: 'the script was interrupted' }), 2_000);
  };
  if (run.signal.aborted) return finish({ status: 'error', message: 'the script was interrupted' });
  run.signal.addEventListener('abort', onAbort, { once: true });
  child.on('message', (raw) => {
    const message = raw as ScriptMessage;
    if (message.type === 'ready') child.send({ type: 'script', source: run.source });
    else if (message.type === 'script-call') answerCall(child, run, message);
    else if (message.type === 'script-done') {
      finish(message.error === undefined ? { status: 'ok', value: message.value ?? null } : { status: 'error', message: message.error });
    }
  });
  child.on('exit', (code, signal) => finish({ status: 'error', message: `script ${run.label} stopped (${signal ?? `exit ${code}`})` }));
});

/** Starts each model-written plugin, and each script, in its own sandboxed Node process. */
export const createNodeRunner = (limits: RunnerLimits = DEFAULT_LIMITS): PluginRunner => ({
  contract: 'plugin-runner@1',
  async start(source, kind, label) {
    const running = new PluginProcess(spawnChild(limits), label, limits);
    await running.load(source, kind);
    return running;
  },
  runScript: (run) => runScriptProcess(limits, run),
});
