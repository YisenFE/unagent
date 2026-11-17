import { HarnessError } from './errors.ts';

/** Small, explicit config readers so every plugin resolves defaults the same way. */
export const configObject = (plugin: string, raw: unknown): Record<string, unknown> => {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new HarnessError('config_invalid', `${plugin}: config must be an object`);
  }
  return raw as Record<string, unknown>;
};

export const configString = (plugin: string, raw: Record<string, unknown>, key: string, fallback?: string): string => {
  const value = raw[key] ?? fallback;
  if (typeof value !== 'string' || value === '') {
    throw new HarnessError('config_invalid', `${plugin}: "${key}" must be a non-empty string`);
  }
  return value;
};

export const configNumber = (plugin: string, raw: Record<string, unknown>, key: string, fallback: number): number => {
  const value = raw[key] ?? fallback;
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new HarnessError('config_invalid', `${plugin}: "${key}" must be a positive number`);
  }
  return value;
};

export const configEnum = <T extends string>(plugin: string, raw: Record<string, unknown>, key: string, allowed: readonly T[], fallback: T): T => {
  const value = raw[key] ?? fallback;
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
    throw new HarnessError('config_invalid', `${plugin}: "${key}" must be one of ${allowed.join(', ')}`);
  }
  return value as T;
};
