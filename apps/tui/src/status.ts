import { addUsage, cacheHitRate, emptyUsage, type RequestId, type SessionEvent, type SessionInfo, type UsageTotals } from '@unagent/contracts';
import type { Style } from './style.ts';
import { sanitize, truncate } from './text.ts';

/** What the status rows under the input box show; folded from attach info and session events. */
export interface StatusState {
  /** Whether the client is attached to a session. */
  connected: boolean;
  /** `null` while attached means the daemon did not send it (an older daemon). */
  info: SessionInfo | null;
  usage: UsageTotals;
  /** Tools the user allowed "for this session" in an approval prompt. */
  sessionAllowed: string[];
  /** Sticky tool presentation; absent on older daemons which only have native. */
  presentation?: 'native' | 'code' | 'auto';
}

export const emptyStatus = (): StatusState => ({ connected: false, info: null, usage: emptyUsage(), sessionAllowed: [] });

/** Tracks the tool name of each approval request so session-wide allows can be listed by name. */
export class StatusTracker {
  state: StatusState = emptyStatus();
  private readonly requestTools = new Map<RequestId, string>();

  /** Called on every (re)attach. */
  attached(info: SessionInfo | undefined): void {
    this.state = { ...this.state, connected: true, info: info ?? null, presentation: info?.presentation ?? 'native' };
  }

  disconnected(): void {
    this.state = { ...this.state, connected: false };
  }

  /** A snapshot replaces the event replay, so it also replaces the folded totals. */
  setUsage(usage: UsageTotals): void {
    this.state = { ...this.state, usage };
  }

  apply(event: SessionEvent): void {
    if (event.type === 'model/usage') this.state = { ...this.state, usage: addUsage(this.state.usage, event.usage) };
    else if (event.type === 'model/changed') this.onModel(event.model, event.contextWindow, event.reasoning);
    else if (event.type === 'presentation/changed') this.state = { ...this.state, presentation: event.presentation };
    else if (event.type === 'approval/requested') this.requestTools.set(event.requestId, event.name);
    else if (event.type === 'approval/resolved') this.onResolved(event.requestId, event.decision === 'allow' && event.scope === 'session');
  }

  /** A switch changes the name, the context denominator and (when logged) the thinking label. */
  private onModel(model: string, contextLimit: number, reasoning?: string | null): void {
    if (this.state.info === null) return;
    this.state = {
      ...this.state,
      info: { ...this.state.info, model, contextLimit, ...(reasoning === undefined ? {} : { reasoning }) },
    };
  }

  private onResolved(requestId: RequestId, sessionAllow: boolean): void {
    const name = this.requestTools.get(requestId);
    this.requestTools.delete(requestId);
    if (!sessionAllow || name === undefined || this.state.sessionAllowed.includes(name)) return;
    this.state = { ...this.state, sessionAllowed: [...this.state.sessionAllowed, name] };
  }
}

/** 950 -> "950", 12_345 -> "12.3k", 1_250_000 -> "1.25M". */
export const formatTokens = (count: number): string => {
  if (count < 1_000) return String(count);
  if (count < 1_000_000) return `${(count / 1_000).toFixed(count < 10_000 ? 2 : 1).replace(/\.?0+$/, '')}k`;
  return `${(count / 1_000_000).toFixed(2).replace(/\.?0+$/, '')}M`;
};

const percent = (ratio: number): string => `${Math.round(ratio * 100)}%`;

/** Context fill: green below 50%, yellow below 80%, red from 80% (where requests start to fail at 100%). */
export const contextColor = (ratio: number, style: Style): ((text: string) => string) =>
  ratio >= 0.8 ? (text) => style.bold(style.red(text)) : ratio >= 0.5 ? style.yellow : style.green;

/** Cache hit rate: green from 50%, yellow from 20%, red below. */
export const cacheColor = (ratio: number, style: Style): ((text: string) => string) =>
  ratio >= 0.5 ? style.green : ratio >= 0.2 ? style.yellow : style.red;

/** Joins segments that are each styled on their own, so nested colors never bleed into each other. */
const join = (parts: string[], style: Style): string => parts.filter((part) => part !== '').join(style.dim(' · '));

/** Row 1, model: model name, thinking setting, context fill. Base color cyan. */
const modelRow = (status: StatusState, style: Style): string => {
  const { info, usage } = status;
  if (!status.connected) return style.dim('connecting to daemon…');
  if (info === null) {
    return style.yellow(process.platform === 'win32'
      ? 'daemon is older than this client: model and usage are unavailable · restart the daemon (Ctrl+C in its terminal)'
      : 'daemon is older than this client: model and usage are unavailable · restart it: pkill -f apps/daemon/src/main.ts');
  }
  const thinking = `${style.cyan('effort')} ${info.reasoning === null ? style.dim('default') : style.magenta(sanitize(info.reasoning))}`;
  const ratio = usage.requests === 0 ? 0 : usage.lastInput / info.contextLimit;
  const fill = contextColor(ratio, style)(percent(ratio));
  const context = `${style.cyan('context')} ${fill} ${style.dim(`${formatTokens(usage.lastInput)}/${formatTokens(info.contextLimit)}`)}`;
  return join([style.bold(style.cyan(sanitize(info.model))), thinking, context], style);
};

/** Row 2, usage: tokens in/out, cache hit rate, reasoning tokens, request count. Base color blue. */
const usageRow = (status: StatusState, style: Style): string => {
  const { usage } = status;
  if (status.info === null && status.connected) return '';
  if (usage.requests === 0) return `${style.blue('tokens')} ${style.dim('0 in · 0 out')}`;
  const hit = cacheHitRate(usage);
  return join([
    `${style.blue('tokens')} ${formatTokens(usage.input)} ${style.blue('in')} ${style.dim('/')} ${formatTokens(usage.output)} ${style.blue('out')}`,
    `${style.blue('cache')} ${hit === null ? style.dim('n/a') : cacheColor(hit, style)(percent(hit))}`,
    usage.reasoning > 0 ? `${style.blue('reasoning')} ${formatTokens(usage.reasoning)}` : '',
    style.dim(`${usage.requests} req`),
  ], style);
};

const approvalSegment = (info: SessionInfo | null, sessionAllowed: string[], style: Style): string => {
  if (info === null) return '';
  if (info.approval === null) return `${style.gray('approval')} ${style.bold(style.red('none (all tools denied)'))}`;
  const { mode, allowTools, denyTools } = info.approval;
  const modeText = mode === 'allow-all' ? style.bold(style.red(mode)) : mode === 'ask' ? style.green(mode) : style.yellow(mode);
  const extras = [
    allowTools.length > 0 ? `+${allowTools.join(',+')}` : '',
    denyTools.length > 0 ? `-${denyTools.join(',-')}` : '',
    sessionAllowed.length > 0 ? `session +${sessionAllowed.join(',+')}` : '',
  ].filter((part) => part !== '');
  return `${style.gray('approval')} ${modeText}${extras.length > 0 ? ` ${style.gray(sanitize(extras.join(' ')))}` : ''}`;
};

/** Row 3, session: id, approval policy, cwd, key hints. Base color gray. */
const sessionRow = (status: StatusState, extra: { sessionId: string | undefined; cwd: string }, style: Style): string =>
  join([
    `${style.gray('session')} ${style.gray(extra.sessionId?.slice(0, 8) ?? '--------')}`,
    approvalSegment(status.info, status.sessionAllowed, style),
    style.gray(sanitize(extra.cwd)),
    style.dim('Enter send · Shift+Enter newline · Ctrl-D quit'),
  ], style);

/** Three rows under the input box: model, usage, session. Each row is cut to `width`. */
export const statusRows = (status: StatusState, extra: { sessionId: string | undefined; cwd: string }, style: Style, width: number): string[] =>
  [modelRow(status, style), usageRow(status, style), sessionRow(status, extra, style)]
    .filter((row) => row !== '')
    .map((row) => truncate(row, width));
