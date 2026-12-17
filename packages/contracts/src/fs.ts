import { rename } from 'node:fs/promises';

/**
 * Rename a temp file over its destination with retries for Windows sharing
 * violations.
 *
 * On Windows an atomic `rename` can fail with EPERM/EACCES when antivirus,
 * search indexers or sync filters briefly hold the destination or the temp
 * file open (the same class of lock as the desktop-client hot-replace
 * EPERM). POSIX rename is atomic and rarely needs this; the retries are
 * harmless there. Unknown errors are rethrown immediately.
 */
export async function renameWithRetry(
  source: string,
  target: string,
  options: { attempts?: number; baseDelayMs?: number } = {},
): Promise<void> {
  const attempts = options.attempts ?? 8;
  const baseDelayMs = options.baseDelayMs ?? 25;
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      await rename(source, target);
      return;
    } catch (error) {
      lastError = error;
      const code = (error as NodeJS.ErrnoException | null)?.code;
      const retryable = code === 'EPERM' || code === 'EACCES' || code === 'EBUSY';
      if (!retryable || attempt === attempts) break;
      await new Promise((resolve) => setTimeout(resolve, baseDelayMs * attempt));
    }
  }
  throw lastError;
}
