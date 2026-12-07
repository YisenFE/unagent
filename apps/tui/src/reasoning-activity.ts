import type { Indicators } from './indicators.ts';
import { reasoningNarration } from './render.ts';

const MAX_BUFFER_CHARS = 4_000;

/**
 * Shows the latest reasoning fragment in the sticky activity row. The full
 * reasoning is rendered from the final model/message event as transcript
 * narration when the message has no visible answer text.
 */
export class ReasoningActivity {
  private tail = '';
  private readonly indicators: Indicators;

  constructor(indicators: Indicators) {
    this.indicators = indicators;
  }

  delta(text: string): void {
    this.tail = `${this.tail}${text}`.slice(-MAX_BUFFER_CHARS);
    this.indicators.setActivity(reasoningNarration(this.tail));
  }

  clear(): void {
    if (this.tail === '') return;
    this.tail = '';
    this.indicators.setActivity('');
  }

  reset(): void {
    this.tail = '';
  }
}
