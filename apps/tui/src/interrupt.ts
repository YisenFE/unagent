const DOUBLE_PRESS_MS = 1500;

export interface InterruptDeps {
  running(): boolean;
  interruptTurn(): Promise<{ interrupted: boolean }>;
  notice(message: string): void;
  close(): void;
  now(): number;
}

/** Esc/Ctrl-C interrupts a run; two Ctrl-C presses while idle exit. */
export class InterruptController {
  private lastCtrlC = 0;
  private readonly deps: InterruptDeps;

  constructor(deps: InterruptDeps) {
    this.deps = deps;
  }

  async handle(source: 'ctrl-c' | 'escape' = 'ctrl-c'): Promise<void> {
    if (this.deps.running()) {
      const { interrupted } = await this.deps.interruptTurn().catch(() => ({ interrupted: false }));
      this.deps.notice(interrupted ? 'Interrupting…' : 'Nothing to interrupt');
      return;
    }
    if (source === 'escape') return;
    const now = this.deps.now();
    if (now - this.lastCtrlC < DOUBLE_PRESS_MS) {
      this.deps.close();
      return;
    }
    this.lastCtrlC = now;
    this.deps.notice('Press Ctrl-C again to exit');
  }
}
