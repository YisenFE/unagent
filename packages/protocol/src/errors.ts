import { isHarnessError, type HarnessErrorCode } from '@unagent/contracts';

export type ErrorKind =
  | 'parse_error'
  | 'invalid_request'
  | 'method_not_found'
  | 'invalid_params'
  | 'internal'
  | 'not_initialized'
  | 'version_unsupported'
  | 'session_not_found'
  | 'session_closed'
  | 'unauthorized'
  | 'approval_not_pending'
  | 'workspace_invalid'
  | 'log_corrupt'
  | 'command_not_found'
  | 'setup_required';

/** `retryable` is part of the protocol; clients must not guess it. */
export const ERRORS: Record<ErrorKind, { code: number; retryable: boolean }> = {
  parse_error: { code: -32700, retryable: false },
  invalid_request: { code: -32600, retryable: false },
  method_not_found: { code: -32601, retryable: false },
  invalid_params: { code: -32602, retryable: false },
  internal: { code: -32603, retryable: true },
  not_initialized: { code: -32001, retryable: false },
  version_unsupported: { code: -32002, retryable: false },
  session_not_found: { code: -32011, retryable: false },
  unauthorized: { code: -32012, retryable: false },
  approval_not_pending: { code: -32013, retryable: false },
  session_closed: { code: -32014, retryable: false },
  workspace_invalid: { code: -32015, retryable: false },
  log_corrupt: { code: -32016, retryable: false },
  command_not_found: { code: -32017, retryable: false },
  setup_required: { code: -32018, retryable: false },
};

export interface RpcErrorData {
  kind: ErrorKind;
  retryable: boolean;
}

export class RpcError extends Error {
  readonly code: number;
  readonly data: RpcErrorData;

  constructor(kind: ErrorKind, message: string) {
    super(message);
    this.name = 'RpcError';
    this.code = ERRORS[kind].code;
    this.data = { kind, retryable: ERRORS[kind].retryable };
  }
}

const HARNESS_TO_KIND: Partial<Record<HarnessErrorCode, ErrorKind>> = {
  session_not_found: 'session_not_found',
  session_closed: 'session_closed',
  unauthorized: 'unauthorized',
  approval_not_pending: 'approval_not_pending',
  config_invalid: 'workspace_invalid',
  setup_required: 'setup_required',
  log_corrupt: 'log_corrupt',
  log_version_unsupported: 'log_corrupt',
  command_not_found: 'command_not_found',
};

/** Maps any thrown value to a wire error; unknown errors become `internal` without leaking stacks. */
export const toRpcError = (error: unknown): RpcError => {
  if (error instanceof RpcError) return error;
  if (isHarnessError(error)) return new RpcError(HARNESS_TO_KIND[error.code] ?? 'internal', error.message);
  return new RpcError('internal', 'internal error');
};
