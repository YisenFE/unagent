import { HarnessError, type ServiceKey, type Services } from '@unagent/contracts';

/**
 * Checks at run time that a service implements a contract version this
 * kernel accepts and has the contract's methods (TypeScript types are erased).
 */
export const requireContract = <K extends ServiceKey>(
  key: K,
  service: Services[K] | undefined,
  accepted: readonly string[],
  methods: readonly string[],
  missingHint: string,
): Services[K] => {
  if (service === undefined) throw new HarnessError('plugin_missing_dependency', `no plugin provides "${key}"; ${missingHint}`);
  const candidate = service as unknown as Record<string, unknown>;
  if (!accepted.includes(candidate.contract as string) || methods.some((method) => typeof candidate[method] !== 'function')) {
    throw new HarnessError('contract_violation', `"${key}" must implement ${accepted.join(' or ')} with ${methods.join(', ')}`);
  }
  return service;
};
