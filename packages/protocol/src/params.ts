import { asRequestId, asSessionId, type RequestId, type SessionId, type UserInputAnswer, type UserInputDecision } from '@unagent/contracts';
import { RpcError } from './errors.ts';

/** Wire-boundary readers: validate types, ignore unknown fields. */
export const paramsObject = (params: unknown): Record<string, unknown> => {
  if (typeof params !== 'object' || params === null || Array.isArray(params)) {
    throw new RpcError('invalid_params', 'params must be an object');
  }
  return params as Record<string, unknown>;
};

export const readString = (params: Record<string, unknown>, key: string): string => {
  const value = params[key];
  if (typeof value !== 'string' || value === '') throw new RpcError('invalid_params', `"${key}" must be a non-empty string`);
  return value;
};

export const readInteger = (params: Record<string, unknown>, key: string, fallback?: number): number => {
  const value = params[key] ?? fallback;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new RpcError('invalid_params', `"${key}" must be a non-negative integer`);
  }
  return value;
};

export const readEnum = <T extends string>(params: Record<string, unknown>, key: string, allowed: readonly T[]): T => {
  const value = params[key];
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
    throw new RpcError('invalid_params', `"${key}" must be one of ${allowed.join(', ')}`);
  }
  return value as T;
};

export const readSessionId = (params: Record<string, unknown>): SessionId => asSessionId(readString(params, 'sessionId'));
export const readRequestId = (params: Record<string, unknown>): RequestId => asRequestId(readString(params, 'requestId'));

const answerFrom = (value: unknown): UserInputAnswer => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new RpcError('invalid_params', '"decision.answer" must be an object');
  }
  const answer = value as Record<string, unknown>;
  if (typeof answer.text !== 'string') throw new RpcError('invalid_params', '"decision.answer.text" must be a string');
  const selectedIndex = answer.selectedIndex === null
    ? null
    : typeof answer.selectedIndex === 'number' && Number.isInteger(answer.selectedIndex) && answer.selectedIndex >= 0
      ? answer.selectedIndex
      : undefined;
  if (selectedIndex === undefined && answer.selectedIndex !== undefined) {
    throw new RpcError('invalid_params', '"decision.answer.selectedIndex" must be a non-negative integer or null');
  }
  return {
    text: answer.text,
    selectedIndex: selectedIndex ?? null,
    custom: answer.custom === true,
  };
};

/** Validates the userInput.respond decision at the RPC boundary. */
export const readUserInputDecision = (params: Record<string, unknown>, key = 'decision'): UserInputDecision => {
  const value = params[key];
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new RpcError('invalid_params', `"${key}" must be an object`);
  }
  const decision = value as Record<string, unknown>;
  const outcome = readEnum(decision, 'outcome', ['answered', 'cancelled'] as const);
  if (outcome === 'answered') return { outcome, answer: answerFrom(decision.answer) };
  if (decision.reason === undefined) return { outcome };
  return { outcome, reason: readEnum(decision, 'reason', ['user', 'interrupted', 'resumed', 'unavailable'] as const) };
};
