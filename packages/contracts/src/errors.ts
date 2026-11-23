export type HarnessErrorCode =
  | 'config_invalid'
  | 'plugin_cycle'
  | 'plugin_missing_dependency'
  | 'plugin_duplicate_service'
  | 'service_missing'
  | 'log_corrupt'
  | 'log_version_unsupported'
  | 'session_not_found'
  | 'session_closed'
  | 'workspace_escape'
  | 'unauthorized'
  | 'approval_not_pending'
  | 'command_not_found';

/** Expected, coded failure that callers may branch on. */
export class HarnessError extends Error {
  readonly code: HarnessErrorCode;

  constructor(code: HarnessErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'HarnessError';
    this.code = code;
  }
}

export const isHarnessError = (error: unknown, code?: HarnessErrorCode): error is HarnessError =>
  error instanceof HarnessError && (code === undefined || error.code === code);
