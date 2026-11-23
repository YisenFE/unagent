import type {
  BeforeApprovalAnswer,
  Risk,
  SessionId,
  StageHandler,
  ToolCall,
  ToolDefinition,
  ToolResult,
} from '@unagent/contracts';
import type { Scope } from '../host/scope.ts';

const message = (cause: unknown): string => (cause instanceof Error ? cause.message : String(cause));

/** Validates a gate answer at run time: anything other than the two tightening answers counts as no answer. */
const readAnswer = (answer: unknown): { deny: string } | { risk: 'high' } | null => {
  const value = answer as Partial<Record<'deny' | 'risk', unknown>> | undefined | null;
  if (typeof value?.deny === 'string') return { deny: value.deny };
  if (value?.risk === 'high') return { risk: 'high' };
  return null;
};

/**
 * Runs every tool/before-approval gate. The first deny wins; a gate that
 * throws denies the call (fail closed). Risk can only go up.
 */
export const runBeforeApproval = async (
  scope: Scope,
  input: { sessionId: SessionId; call: ToolCall; tool: ToolDefinition },
): Promise<{ deny: string | null; risk: Risk }> => {
  let risk: Risk = input.tool.annotations.readOnly === true ? 'low' : 'high';
  for (const handler of scope.hooks('stage:tool/before-approval') as StageHandler<'tool/before-approval'>[]) {
    let answer: BeforeApprovalAnswer;
    try {
      answer = await handler({
        sessionId: input.sessionId, callId: input.call.id, tool: input.tool.name, args: input.call.args, annotations: input.tool.annotations, risk,
      });
    } catch (cause) {
      return { deny: `blocked: an approval gate failed (${message(cause)})`, risk };
    }
    const checked = readAnswer(answer);
    if (checked !== null && 'deny' in checked) return { deny: `blocked: ${checked.deny}`, risk };
    if (checked !== null) risk = 'high';
  }
  return { deny: null, risk };
};

const isToolResult = (value: unknown): value is ToolResult => {
  const result = value as Partial<ToolResult> | undefined;
  if (result?.status === 'ok') return 'output' in result;
  return result?.status === 'error' && typeof result.code === 'string' && typeof result.message === 'string';
};

/**
 * Runs every tool/after-execute hook in order; each sees the previous result.
 * A hook that throws or returns something that is not a ToolResult turns the
 * result into an error, so unredacted output never slips through.
 */
export const runAfterExecute = async (
  scope: Scope,
  input: { sessionId: SessionId; callId: ToolCall['id']; tool: string; args: ToolCall['args']; result: ToolResult },
): Promise<ToolResult> => {
  let result = input.result;
  for (const handler of scope.hooks('stage:tool/after-execute') as StageHandler<'tool/after-execute'>[]) {
    let next: unknown;
    try {
      next = await handler({ ...input, result });
    } catch (cause) {
      return { status: 'error', code: 'failed', message: `a result hook failed (${message(cause)}); the output was withheld` };
    }
    if (!isToolResult(next)) return { status: 'error', code: 'failed', message: 'a result hook returned an invalid result; the output was withheld' };
    result = next;
  }
  return result;
};
