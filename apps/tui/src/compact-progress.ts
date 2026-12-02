import type { CompactProgress } from '@unagent/contracts';
import type { Indicators } from './indicators.ts';
import type { Screen } from './screen.ts';
import type { Style } from './style.ts';
import type { ViewManager } from './views.ts';

/** The app pieces {@link compactProgressHandler} adapts onto {@link CompactProgressSink}. */
export interface CompactHost {
  screen: Screen;
  indicators: Indicators;
  views: ViewManager;
  style: Style;
  finishStream(): void;
}

/** Builds the `onCompact` client callback with the TUI app's concrete pieces. */
export const compactProgressHandler = (host: CompactHost): ((progress: CompactProgress) => void) =>
  (progress) =>
    handleCompactProgress(progress, {
      interactive: host.screen.interactive,
      setActivity: (text) => host.indicators.setActivity(text),
      refresh: () => host.screen.refresh(),
      printDim: (line) => host.screen.print(host.style.dim(line)),
      printLine: (main, replay) => host.views.print(main, replay ?? main),
      cyan: (text) => host.style.cyan(text),
      yellow: (text) => host.style.yellow(text),
      dim: (text) => host.style.dim(text),
      finishStream: () => host.finishStream(),
    });

/** Surface the ephemeral auto-compaction progress on whatever UI surface is available. */
export interface CompactProgressSink {
  interactive: boolean;
  /** Sticky spinner text while start/summarizing; '' clears it. */
  setActivity(text: string): void;
  refresh(): void;
  /** Dim transient line in plain (non-interactive) mode. */
  printDim(line: string): void;
  /** Committed transcript line for the final result. */
  printLine(main: string, replay?: string): void;
  cyan(text: string): string;
  yellow(text: string): string;
  dim(text: string): string;
  finishStream(): void;
}

/**
 * start/summarizing drive the sticky activity row (the summarizer can take
 * tens of seconds); done commits a transcript line; failed warns; skipped
 * stays quiet because the kernel either continues or raises the hard error.
 */
export const handleCompactProgress = (progress: CompactProgress, sink: CompactProgressSink): void => {
  if (progress.phase === 'start' || progress.phase === 'summarizing') {
    sink.finishStream();
    if (sink.interactive) {
      sink.setActivity(`compacting context — ${progress.text}`);
      sink.refresh();
    } else {
      sink.printDim(`· compact: ${progress.text}`);
    }
    return;
  }
  sink.setActivity('');
  if (progress.phase === 'done') {
    const text = `✦ ${progress.text}`;
    sink.printLine(sink.cyan(text), sink.dim(text));
  } else if (progress.phase === 'failed') {
    sink.printLine(sink.yellow(`! compact failed: ${progress.text}`));
  }
  sink.refresh();
};
