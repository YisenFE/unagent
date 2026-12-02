import type { Writable } from 'node:stream';
import { playPixelIntro, renderHeader, type HeaderData } from './header.ts';
import type { Screen } from './screen.ts';
import type { SessionClient } from './session-client.ts';
import type { Style } from './style.ts';

/** Attach slower than this skips the pixel intro and reveals the connecting UI immediately. */
const START_FAST_MS = 350;
const PLAIN_HINT = '· Ctrl-C interrupts · / lists commands · unagent resume <id> restores a session';

export interface StartupDeps {
  screen: Screen;
  client: SessionClient;
  style: Style;
  output: Writable;
  cwd: string;
  /** Current model from the status tracker, known after a fast attach. */
  model(): string | undefined;
}

/**
 * Holds attach-time replay back until the header can print above it. Fast attach plays the pixel
 * intro; a missing/slow daemon (often --no-daemon) shows the header and live UI at once instead of
 * leaving a blank raw-mode terminal.
 */
export const runStartup = async ({ screen, client, style, output, cwd, model }: StartupDeps): Promise<void> => {
  screen.hold();
  const attached = client.start();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const slow = new Promise<'slow'>((resolve) => {
    timer = setTimeout(() => resolve('slow'), START_FAST_MS);
    timer.unref?.();
  });
  const speed = await Promise.race([attached.then(() => 'fast' as const), slow]);
  clearTimeout(timer);

  const headerData = (withModel: boolean): HeaderData => ({
    cwd,
    sessionId: client.sessionId,
    ...(withModel ? { model: model() } : {}),
  });

  if (speed === 'slow') {
    // Do not block startup on `attached`: with a dead socket it retries forever and must not keep
    // `app.start()` pending, otherwise the Ctrl-C exit path in main never reaches `app.closed`.
    screen.release(renderHeader(headerData(false), style, screen.width));
    if (screen.interactive) screen.refresh();
    else screen.print(style.dim(PLAIN_HINT));
    void attached.then(() => {
      if (screen.interactive) screen.refresh();
    });
    return;
  }

  const data = headerData(true);
  if (screen.interactive) await playPixelIntro(output, data, style, screen.width);
  screen.release(renderHeader(data, style, screen.width));
  if (screen.interactive) screen.refresh();
  else screen.print(style.dim(PLAIN_HINT));
};
