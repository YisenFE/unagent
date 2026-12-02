import { HarnessError, type ModelChoice, type ModelDirectory, type OpenedModel } from '@unagent/contracts';
import type { Scope } from '../host/scope.ts';
import type { EventLog } from '../log/event-log.ts';
import { latestModel } from './directory.ts';

export interface ModelSwitcherOptions {
  scope: Scope;
  log: EventLog;
  /** Absent when the daemon configured no models: the session then runs the profile's and cannot switch. */
  directory?: ModelDirectory;
  /** Name of the profile's model, shown by `/model` until the session switches. */
  defaultModel?: string;
  /** The limit the session starts with, before any switch. */
  contextLimit: number;
  /** Told after the switch is logged, so the daemon can remember it as `selected_model`. */
  onChange?: (choice: ModelChoice) => void;
}

/**
 * Which model one session runs: the profile's until `/model` names another, then
 * a provider of its own in the session scope. The switch is applied at a turn
 * boundary, never mid-turn, and logged as `model/changed` so it survives resume.
 */
export class ModelSwitcher {
  private readonly options: ModelSwitcherOptions;
  private value: string | null;
  /** Removes the session's own `model` service again, revealing the profile's. */
  private disposer: (() => void) | undefined;
  private limit: number;
  private pending: { opened: OpenedModel; by: string } | null = null;

  constructor(options: ModelSwitcherOptions) {
    this.options = options;
    this.value = latestModel(options.log.events)?.model ?? null;
    this.limit = options.contextLimit;
  }

  /** The models this session may switch to; empty when the daemon configured none. */
  list(): readonly ModelChoice[] {
    return this.options.directory?.list() ?? [];
  }

  /** The model this session runs now; after resume, what its log says it last switched to. */
  name(): string {
    if (this.value !== null) return this.value;
    return this.options.defaultModel ?? this.options.scope.tryGet('model')?.id ?? 'none';
  }

  /** Requests estimated above this many prompt tokens fail instead of being sent. */
  contextLimit(): number {
    return this.limit;
  }

  /**
   * Switches the model, or holds the request until the running turn ends. The
   * provider is loaded first, so a name that does not work changes nothing.
   */
  async set(name: string, by: string, running: boolean): Promise<'now' | 'next-turn'> {
    const directory = this.options.directory;
    if (directory === undefined) {
      throw new HarnessError('model_unknown', 'this daemon configured no models to switch to');
    }
    const opened = await directory.open(name);
    if (running) {
      this.pending = { opened, by };
      return 'next-turn';
    }
    await this.commit(opened, by);
    return 'now';
  }

  /**
   * Restores the model from the log on resume. Fails closed: running on another
   * model would silently change what the conversation continues with.
   */
  async restore(): Promise<void> {
    const name = this.value;
    if (name === null) return;
    const directory = this.options.directory;
    if (directory === undefined) {
      throw new HarnessError('config_invalid', `this session ran on model "${name}", but this daemon has no models configured`);
    }
    let opened: OpenedModel;
    try {
      opened = await directory.open(name);
    } catch (error) {
      throw new HarnessError('config_invalid', `this session ran on model "${name}", which is gone: ${error instanceof Error ? error.message : String(error)}`);
    }
    this.disposer = this.options.scope.provide('model', opened.provider);
    this.value = opened.choice.name;
    this.limit = opened.choice.contextWindow;
  }

  /** Applies a switch requested during a turn; called at every turn boundary and when the session goes idle. */
  async applyPending(): Promise<void> {
    const pending = this.pending;
    if (pending === null) return;
    this.pending = null;
    await this.commit(pending.opened, pending.by);
  }

  private async commit(opened: OpenedModel, by: string): Promise<void> {
    // A scope refuses a second `model` of its own, so the old shadow goes first; the
    // provider is already opened, so nothing can fail between the two calls. This is
    // what makes a second switch in the same session work.
    this.disposer?.();
    this.disposer = this.options.scope.provide('model', opened.provider);
    this.value = opened.choice.name;
    this.limit = opened.choice.contextWindow;
    await this.options.log.append({
      type: 'model/changed', model: opened.choice.name, provider: opened.choice.provider,
      contextWindow: opened.choice.contextWindow, by,
    });
    this.options.onChange?.(opened.choice);
  }
}
