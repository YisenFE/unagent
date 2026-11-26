import {
  PROMPT_CONTRACTS,
  asCallId,
  type AssistantMessage,
  type ProviderBlocks,
  type SessionApprovalPolicy,
  type ModelRequest,
  type SessionEvent,
  type SessionEventDraft,
  type TokenUsage,
  type ToolCall,
  type TurnId,
} from '@unagent/contracts';
import { requireContract } from '../host/contracts.ts';
import type { Scope } from '../host/scope.ts';
import { newCallId } from '../ids.ts';
import { requireContext } from './context.ts';

export interface ModelCallEnv {
  scope: Scope;
  cwd: string;
  maxContextTokens: number;
  turnId: TurnId;
  events: () => readonly SessionEvent[];
  append: (draft: SessionEventDraft) => Promise<unknown>;
  onDelta: (turnId: TurnId, text: string) => void;
  onReasoning: (turnId: TurnId, text: string) => void;
  /** The session's approval override; provider-run tools it denies are not offered. */
  sessionPolicy?: () => SessionApprovalPolicy | null;
}

export type StepOutcome =
  | { kind: 'message'; message: AssistantMessage }
  | { kind: 'interrupted' }
  | { kind: 'failed'; error: string };

/** Copies only the usage fields, so provider-specific extras never reach the log. */
const toUsage = (event: TokenUsage): TokenUsage => ({
  input: event.input,
  output: event.output,
  ...(event.cached === undefined ? {} : { cached: event.cached }),
  ...(event.reasoning === undefined ? {} : { reasoning: event.reasoning }),
});

/** Rough size check (4 chars per token); the guard only needs the order of magnitude. */
const estimateTokens = (request: ModelRequest): number => Math.ceil(JSON.stringify(request).length / 4);

const withReasoning = (message: Omit<AssistantMessage, 'reasoning'>, reasoning: string): AssistantMessage =>
  reasoning === '' ? message : { ...message, reasoning };

const withRaw = (message: AssistantMessage, raw: ProviderBlocks | undefined): AssistantMessage => (raw === undefined ? message : { ...message, raw });

const errorText = (cause: unknown): string => (cause instanceof Error ? cause.message : String(cause));

/**
 * Provider-run tools for this request. They skip the tool pipeline, so the
 * kernel drops one the user denied for the session (or that approval-mode
 * read-only rules out) and one a client tool of the same name replaces.
 */
const allowedServerTools = (env: ModelCallEnv, clientTools: readonly string[]): string[] => {
  const offered = env.scope.tryGet('model')?.serverTools ?? [];
  const policy = env.sessionPolicy?.() ?? null;
  const mode = policy?.mode ?? env.scope.tryGet('approver')?.describe?.().mode;
  if (mode === 'read-only') return [];
  const denied = new Set([...(policy?.denyTools ?? []), ...(env.scope.tryGet('approver')?.describe?.().denyTools ?? [])]);
  return offered.filter((name) => !denied.has(name) && !clientTools.includes(name));
};

/**
 * A provider-run search is not in the tool list the model reads, so without
 * this the model says it has no web search and guesses URLs for web_fetch.
 * Added only while the search is offered, so it is never wrong.
 */
export const SERVER_SEARCH_NOTE = [
  '# Web search',
  '',
  'You can search the web directly: the model provider runs web_search for you, so it is not in your tool list.',
  'When you need current information or do not know the URL, search first.',
  'Use web_fetch only to read a URL you already have.',
  'Do not end a reply by saying you will search; search in the same reply.',
].join('\n');

/**
 * The tool description alone rarely makes a model reach for run_script, so
 * it is named in the system prompt too, with when it pays off. Added only
 * while run_script is in the request.
 */
export const SCRIPT_NOTE = [
  '# Scripts',
  '',
  'Before you call a tool, check whether the steps you are about to take can be combined into one run_script. If they can, prefer run_script.',
  'This is not only for bulk work: a script can chain steps (find the file, read it, extract what you need), branch on results with ordinary code, run independent steps in parallel with Promise.all, and start agents.',
  'Only the value the script returns is added to your context, so you spend fewer model requests and less context than calling the tools one at a time.',
  'Call a tool directly only when it is the one step you need, or when you have to see a result yourself before you can decide what to do next.',
  '',
  'Example: line counts of every .ts file under src, without reading any file into your context.',
  '',
  '```js',
  'export default async ({ call }) => {',
  "  const files = (await call('glob', { pattern: 'src/**/*.ts' })).output;",
  "  const sizes = await Promise.all(files.map(async (path) => [path, (await call('read_file', { path })).output.split('\\n').length]));",
  '  return Object.fromEntries(sizes);',
  '};',
  '```',
  "run_script input: { purpose: 'line counts under src', tools: ['glob', 'read_file'], source: <the module above> }",
].join('\n');

const withNote = (system: string, serverTools: readonly string[], toolNames: readonly string[]): string => {
  const notes = [
    ...(serverTools.includes('web_search') ? [SERVER_SEARCH_NOTE] : []),
    ...(toolNames.includes('run_script') ? [SCRIPT_NOTE] : []),
  ];
  return [system, ...notes].filter((part) => part !== '').join('\n\n');
};

/** Model-visible input comes only from the log ("model-visible means logged"), the prompt and the registered tools. */
const buildRequest = async (env: ModelCallEnv): Promise<ModelRequest> => {
  const configured = env.scope.tryGet('prompt');
  const prompt = configured === undefined ? undefined : requireContract('prompt', configured, PROMPT_CONTRACTS, ['build'], '');
  const tools = env.scope.get('tools').list().map(({ name, description, input }) => ({ name, description, input }));
  const serverTools = allowedServerTools(env, tools.map((tool) => tool.name));
  return {
    system: withNote(prompt === undefined ? '' : await prompt.build(env.cwd), serverTools, tools.map((tool) => tool.name)),
    messages: requireContext(env.scope).project(env.events()),
    tools,
    ...(serverTools.length === 0 ? {} : { serverTools }),
  };
};

type Streamed =
  | { kind: 'done'; text: string; reasoning: string; toolCalls: ToolCall[]; raw: ProviderBlocks | undefined }
  | { kind: 'interrupted'; text: string; reasoning: string }
  | { kind: 'failed'; error: string; text: string };

const stream = async (env: ModelCallEnv, request: ModelRequest, step: number, signal: AbortSignal): Promise<Streamed> => {
  let text = '';
  let reasoning = '';
  const toolCalls: ToolCall[] = [];
  let usage: TokenUsage | undefined;
  let raw: ProviderBlocks | undefined;
  try {
    for await (const event of env.scope.get('model').stream(request, signal)) {
      if (signal.aborted) break;
      if (event.type === 'usage') usage = toUsage(event);
      else if (event.type === 'reasoning.delta') {
        reasoning += event.text;
        env.onReasoning(env.turnId, event.text);
      } else if (event.type === 'text.delta') {
        text += event.text;
        env.onDelta(env.turnId, event.text);
      } else if (event.type === 'message.raw') {
        raw = { provider: event.provider, content: event.content };
      } else if (event.type === 'tool.call') {
        toolCalls.push({ id: event.id === '' ? newCallId() : asCallId(event.id), name: event.name, args: event.args });
      }
    }
  } catch (cause) {
    if (signal.aborted) return { kind: 'interrupted', text, reasoning };
    return { kind: 'failed', error: errorText(cause), text };
  } finally {
    // Tokens are billed even when the step is interrupted or fails, so record what the provider reported.
    if (usage !== undefined) await env.append({ type: 'model/usage', turnId: env.turnId, step, usage });
  }
  if (signal.aborted) return { kind: 'interrupted', text, reasoning };
  return { kind: 'done', text, reasoning, toolCalls, raw };
};

/**
 * Sends one model request and logs what the step produced: usage, then the
 * message, the partial message of an interrupted stream, or the failed attempt.
 */
export const runModelStep = async (env: ModelCallEnv, step: number, signal: AbortSignal): Promise<StepOutcome> => {
  const { turnId } = env;
  const request = await buildRequest(env);
  const estimate = estimateTokens(request);
  if (estimate > env.maxContextTokens) {
    const error = `request is about ${estimate} tokens, above the ${env.maxContextTokens} token limit`;
    await env.append({ type: 'model/attempt', turnId, step, error, partialText: '' });
    return { kind: 'failed', error };
  }
  const result = await stream(env, request, step, signal);
  if (result.kind === 'interrupted') {
    // Text the user already saw stays model-visible; incomplete tool calls are dropped.
    if (result.text !== '' || result.reasoning !== '') {
      const message = withReasoning({ text: result.text, toolCalls: [] }, result.reasoning);
      await env.append({ type: 'model/message', turnId, step, message, partial: true });
    }
    return { kind: 'interrupted' };
  }
  if (result.kind === 'failed') {
    await env.append({ type: 'model/attempt', turnId, step, error: result.error, partialText: result.text });
    return { kind: 'failed', error: result.error };
  }
  const message = withRaw(withReasoning({ text: result.text, toolCalls: result.toolCalls }, result.reasoning), result.raw);
  await env.append({ type: 'model/message', turnId, step, message, partial: false });
  return { kind: 'message', message };
};
