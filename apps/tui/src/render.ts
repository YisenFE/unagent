import type { EventOf, JsonValue, SessionEvent, SessionSnapshot, AgentRef, ToolResult, TurnOutcome } from '@unagent/contracts';
import type { Style } from './style.ts';
import { NO_WRAP } from './layout.ts';
import { renderMarkdown } from './markdown/index.ts';
import { sanitize, truncate } from './text.ts';

const MAX_PREVIEW = 160;

/** One-line, width-limited, escape-free preview of untrusted text or JSON. */
export const preview = (value: JsonValue | string, max = MAX_PREVIEW): string => {
  const text = sanitize(typeof value === 'string' ? value : JSON.stringify(value)).replace(/\s+/g, ' ').trim();
  return truncate(text, max);
};

const REASONING_NARRATION_MAX = 180;

/**
 * Turns potentially long provider reasoning into the latest actionable line.
 * Tool-call-only messages use this as their short "what now" narration; the
 * full reasoning stays in the event log and is not dumped into the transcript.
 */
export const reasoningNarration = (reasoning: string | undefined): string => {
  if (reasoning === undefined || reasoning.trim() === '') return '';
  const lastLine = sanitize(reasoning)
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => /\p{L}/u.test(line))
    .at(-1) ?? '';
  const sentences = lastLine
    .split(/(?<=[。！？!?])\s*|(?<=[.!?])\s+(?=[A-Z"'(])/u)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
  const lastSentence = sentences.at(-1) ?? lastLine;
  // A trailing filler such as "Do it." is less useful than the sentence before it.
  const narration = lastSentence.length < 24 && sentences.length > 1 ? (sentences.at(-2) ?? lastSentence) : lastSentence;
  return preview(narration.replace(/^[-*]\s+/u, ''), REASONING_NARRATION_MAX);
};

const branch = (style: Style): string => `  ${style.dim('⎿')}`;

const PLAN_MARK: Record<string, string> = { pending: '☐', in_progress: '◐', completed: '☑' };

/**
 * An update_plan result ({ plan: [{ step, status }], summary }) as a checklist; null for any other
 * shape. tool/result carries no tool name, so the shape decides; a lookalike just renders as a list.
 */
const renderPlan = (output: unknown, style: Style): string | null => {
  const plan = (output as { plan?: unknown } | null)?.plan;
  if (!Array.isArray(plan) || plan.length === 0) return null;
  const lines: string[] = [];
  for (const item of plan as { step?: unknown; status?: unknown }[]) {
    const mark = typeof item.status === 'string' ? PLAN_MARK[item.status] : undefined;
    if (mark === undefined || typeof item.step !== 'string') return null;
    const text = sanitize(truncate(item.step, 160));
    lines.push(`   ${item.status === 'completed' ? style.dim(`${mark} ${text}`) : item.status === 'in_progress' ? style.bold(`${mark} ${text}`) : `${mark} ${text}`}`);
  }
  const summary = (output as { summary?: unknown }).summary;
  if (typeof summary !== 'string') return null;
  return [`${branch(style)} ${style.green('plan')} ${style.dim(sanitize(summary))}`, ...lines].join('\n');
};

const renderResult = (result: ToolResult, style: Style): string => {
  if (result.status === 'ok') {
    const plan = renderPlan(result.output, style);
    if (plan !== null) return plan;
  }
  return result.status === 'ok'
    ? `${branch(style)} ${style.green('ok')} ${style.dim(preview(result.output))}`
    : `${branch(style)} ${style.red(result.code)} ${preview(result.message)}`;
};

/** Full markdown rendering of an assistant message body. */
const renderMarkdownText = (text: string, partial: boolean, style: Style): string | null => {
  const rows = renderMarkdown(sanitize(text), style);
  if (rows.length === 0) return null;
  return partial ? [...rows, style.dim('(interrupted)')].join('\n') : rows.join('\n');
};

/** Streamed text is already on screen; replay renders body text, falling back to a short reasoning line. */
const renderMessage = (event: EventOf<'model/message'>, streamed: boolean, style: Style): string | null => {
  if (streamed) return null;
  if (event.message.text.trim() !== '') return renderMarkdownText(event.message.text, event.partial, style);
  const narration = reasoningNarration(event.message.reasoning);
  if (narration === '') return null;
  const rendered = renderMarkdownText(narration, event.partial, style);
  return rendered === null ? null : `${style.magenta('✻')} ${rendered}`;
};

const renderOutcome = (outcome: TurnOutcome, style: Style): string | null => {
  if (outcome.status === 'completed') return null;
  if (outcome.status === 'failed') return style.red(`✗ turn failed: ${sanitize(outcome.error)}`);
  return style.yellow(`⚠ interrupted${outcome.reason === 'crash' ? ' by a daemon crash' : ''}`);
};

const DECISION_LABEL = { allow: 'allowed', deny: 'denied', expired: 'expired' } as const;

export const renderUserInput = (text: string, style: Style): string => `\n${style.cyan('❯')} ${style.bold(sanitize(text))}`;

export const renderToolCall = (name: string, args: JsonValue | string, style: Style): string =>
  `${style.magenta('⏺')} ${style.bold(sanitize(name))} ${style.dim(preview(args, 100))}`;

/** Indent for a call a run_script made, so its calls read as one block under the script. */
const SCRIPT_INDENT = '    ';

/**
 * Calls made by a script, per session, with their tool names. tool/result
 * carries no parent or name, so a result is matched to its tool/requested.
 * Old sessions are dropped first.
 */
const scriptCalls = new Map<string, Map<string, string>>();
const MAX_TRACKED_SESSIONS = 64;

const markScriptCall = (sessionId: string, callId: string, name: string): void => {
  let calls = scriptCalls.get(sessionId);
  if (calls === undefined) {
    if (scriptCalls.size >= MAX_TRACKED_SESSIONS) scriptCalls.delete(scriptCalls.keys().next().value as string);
    calls = new Map();
    scriptCalls.set(sessionId, calls);
  }
  calls.set(callId, name);
};

const scriptCallName = (sessionId: string, callId: string): string | undefined => scriptCalls.get(sessionId)?.get(callId);

/** Tool lines are cut at the terminal width, never wrapped. */
const oneLine = (line: string): string => line.split('\n').map((part) => `${NO_WRAP}${part}`).join('\n');

/** A script's call line: indented, with a gutter mark so the block stands out, cut at the width. */
const nested = (line: string, style: Style): string => line.split('\n').map((part) => `${NO_WRAP}${SCRIPT_INDENT}${style.dim('│')} ${part}`).join('\n');

/**
 * Text (or null) for one event. `streamed` tells whether the assistant text
 * was already printed through deltas, so it is not printed twice.
 */
export const renderEvent = (event: SessionEvent, streamed: boolean, style: Style): string | null => {
  switch (event.type) {
    case 'input/accepted':
      return event.mode === 'workflow' ? `${renderUserInput(event.text, style)} ${style.magenta('[workflow]')}` : renderUserInput(event.text, style);
    case 'model/message':
      return renderMessage(event, streamed, style);
    case 'model/attempt':
      return style.red(`✗ model error: ${sanitize(event.error)}`);
    case 'tool/requested':
      if (event.parent === undefined) return oneLine(renderToolCall(event.name, event.args, style));
      markScriptCall(event.sessionId, event.callId, event.name);
      return nested(renderToolCall(event.name, event.args, style), style);
    case 'tool/result': {
      const name = scriptCallName(event.sessionId, event.callId);
      if (name === undefined) return oneLine(renderResult(event.result, style));
      // Parallel calls finish out of order, so a script's result line says which tool it belongs to.
      return nested(renderResult(event.result, style).replace(style.dim('⎿'), `${style.dim('⎿')} ${style.dim(sanitize(name))}`), style);
    }
    case 'approval/resolved':
      return `${branch(style)} ${style.dim(`${DECISION_LABEL[event.decision]}${event.scope === 'session' ? ' for this session' : ''} by ${sanitize(event.by)}`)}`;
    case 'turn/completed':
      return renderOutcome(event.outcome, style);
    case 'session/resumed':
      return style.dim(`· session resumed: ${event.interruptedCalls.length} interrupted call(s), ${event.expiredApprovals.length} expired approval(s)`);
    case 'log/repaired':
      return style.yellow(`⚠ log repaired: dropped ${event.droppedBytes} bytes of an incomplete record`);
    default:
      return null;
  }
};

export const approvalChoices = (style: Style): string =>
  `${style.bold('y')} allow once   ${style.bold('a')} allow for this session   ${style.bold('n')} deny`;

/** Single-line approval prompt for non-interactive output. */
/** Who is asking, e.g. "subagent writer (session 1a2b3c4d)"; nested subagents also say how deep they are. */
export const describeSubagent = (subagent: AgentRef): string =>
  `${subagent.kind === 'agent' ? 'agent' : 'subagent'} ${sanitize(subagent.name)} (${subagent.label === undefined ? '' : `${sanitize(subagent.label)}, `}session ${subagent.sessionId.slice(0, 8)}${subagent.depth > 1 ? `, nested ${subagent.depth} levels` : ''})`;

/** Single-line approval prompt for non-interactive output. */
export const approvalPrompt = (name: string, args: JsonValue, style: Style, subagent: AgentRef | null = null): string =>
  `${style.yellow('?')} ${subagent === null ? '' : `${style.magenta(describeSubagent(subagent))} asks: `}Allow ${style.bold(sanitize(name))} ${preview(args, 200)}   ${approvalChoices(style)}`;

const subagentTag = (subagent: AgentRef, style: Style): string => `  ${style.magenta(`[${sanitize(subagent.name)}]`)}`;

/** Transcript lines for a subagent's event, tagged with its name; null for events not worth a line. */
export const renderSubagentEvent = (subagent: AgentRef, event: SessionEvent, style: Style): string | null => {
  const tag = subagentTag(subagent, style);
  switch (event.type) {
    case 'input/accepted':
      return `${tag} ${style.dim(event.source === 'peer' ? 'team:' : 'task:')} ${preview(event.text, 200)}`;
    case 'model/message': {
      const narration = event.message.text.trim() !== '' ? preview(event.message.text, 200) : reasoningNarration(event.message.reasoning);
      return narration === '' ? null : `${tag} ${narration}`;
    }
    case 'turn/completed':
      return event.outcome.status === 'completed' ? `${tag} ${style.green('✓ answered')}` : `${tag} ${renderOutcome(event.outcome, style) ?? ''}`;
    case 'tool/requested':
    case 'tool/result':
    case 'approval/resolved':
    case 'model/attempt': {
      const line = renderEvent(event, false, style);
      return line === null ? null : `${tag} ${line.trimStart()}`;
    }
    default:
      return null;
  }
};

export const renderSubagentChange = (change: 'opened' | 'closed', subagent: AgentRef, style: Style): string =>
  `${subagentTag(subagent, style)} ${style.dim(change === 'opened' ? `${describeSubagent(subagent)} started` : 'closed')}`;

/** Transcript lines for a snapshot sent instead of a long replay. */
export const renderSnapshot = (snapshot: SessionSnapshot, style: Style): string[] => [
  style.dim(`· resynced at seq ${snapshot.lastSeq}`),
  ...snapshot.transcript.flatMap((item) => {
    switch (item.kind) {
      case 'user': return [renderUserInput(item.text, style)];
      case 'assistant': {
        const narration = item.source === 'reasoning' ? reasoningNarration(item.text) : item.text;
        const rendered = renderMarkdownText(narration, item.partial, style);
        if (rendered === null) return [];
        const line = item.source === 'reasoning' ? `${style.magenta('✻')} ${rendered}` : rendered;
        return line.split('\n');
      }
      case 'tool': return [`${renderToolCall(item.name, item.summary, style)} ${item.status === 'error' ? style.red('error') : style.dim(item.status)}`];
      case 'turn': return [item.outcome === 'failed' ? style.red(`✗ turn failed: ${sanitize(item.detail)}`) : style.yellow(`⚠ ${item.outcome}: ${item.detail}`)];
    }
  }),
];
