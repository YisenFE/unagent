/**
 * Bridges session text streams onto the screen: reasoning keeps its dim italic
 * raw stream, while answer deltas flow through the markdown streamer so blocks
 * (tables, lists, fenced code) are rendered as they become complete.
 */
import { MarkdownStream } from './markdown/index.ts';
import type { Screen } from './screen.ts';
import type { Style } from './style.ts';
import { sanitize } from './text.ts';
import type { ViewManager } from './views.ts';

export class TextStreamBridge {
  private thinking = false;
  private readonly md: MarkdownStream;
  private readonly screen: Screen;
  private readonly views: ViewManager;
  private readonly style: Style;

  constructor(screen: Screen, views: ViewManager, style: Style) {
    this.screen = screen;
    this.views = views;
    this.style = style;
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

  /** Answer text; starts on its own line after any reasoning block. */
  delta(text: string): void {
    if (!this.views.onMain) return;
    if (this.thinking) {
      this.thinking = false;
      this.screen.endStream();
    }
    this.md.append(text);
  }

  /** Model reasoning, shown dim and italic until the first answer delta. */
  reasoning(text: string): void {
    if (!this.views.onMain) return;
    if (!this.thinking) {
      this.thinking = true;
      this.screen.stream(this.style.dim('✻ '));
    }
    // Style each chunk on its own so the dim attribute never spans a committed line break.
    const styled = sanitize(text)
      .split('\n')
      .map((line) => (line === '' ? '' : this.style.dim(this.style.italic(line))))
      .join('\n');
    this.screen.stream(styled);
  }

  /** End of a model message or turn: commit the open markdown tail and any raw reasoning line. */
  finish(): void {
    this.thinking = false;
    this.md.finish();
    this.screen.endStream();
  }

  /** A new turn starts with empty buffers. */
  reset(): void {
    this.thinking = false;
    this.md.reset();
  }
}
