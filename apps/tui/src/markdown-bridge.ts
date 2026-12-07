/**
 * Bridges streamed assistant answer text onto the screen through the
 * markdown-aware streamer so blocks (tables, lists, fenced code) are rendered
 * as they become complete. Reasoning is surfaced by the app as activity while
 * streaming and rendered from the final event when no answer text exists.
 */
import { MarkdownStream } from './markdown/index.ts';
import type { Screen } from './screen.ts';
import type { Style } from './style.ts';
import type { ViewManager } from './views.ts';

export class TextStreamBridge {
  private readonly md: MarkdownStream;
  private readonly views: ViewManager;

  constructor(screen: Screen, views: ViewManager, style: Style) {
    this.views = views;
    this.md = new MarkdownStream(
      {
        width: () => screen.width,
        interactive: screen.interactive,
        commit: (rows) => views.commitRows(rows),
        replacePartial: (text) => screen.setPartial(text),
      },
      style,
    );
  }

  /** Answer text; starts on its own line after any reasoning activity. */
  delta(text: string): void {
    if (!this.views.onMain) return;
    this.md.append(text);
  }

  /** End of a model message or turn: commit the open markdown tail. */
  finish(): void {
    this.md.finish();
  }

  /** A new turn starts with empty buffers. */
  reset(): void {
    this.md.reset();
  }
}
