const SPINNER_MS = 80;
const NOTICE_MS = 2000;

/** Spinner frame counter, a sticky activity line and a short-lived notice; both redraw through `refresh`. */
export class Indicators {
  frame = 0;
  notice = '';
  /** Sticky spinner text for a long in-kernel activity such as auto-compaction. */
  activity = '';
  private spinner: NodeJS.Timeout | undefined;
  private noticeTimer: NodeJS.Timeout | undefined;
  private readonly refresh: () => void;

  constructor(refresh: () => void) {
    this.refresh = refresh;
  }

  spin(running: boolean): void {
    if (running && this.spinner === undefined) {
      this.spinner = setInterval(() => {
        this.frame += 1;
        this.refresh();
      }, SPINNER_MS);
      this.spinner.unref();
    } else if (!running) {
      clearInterval(this.spinner);
      this.spinner = undefined;
    }
  }

  /** Sets or clears the sticky activity text; no timeout of its own. */
  setActivity(text: string): void {
    this.activity = text;
    this.refresh();
  }

  show(text: string): void {
    this.notice = text;
    clearTimeout(this.noticeTimer);
    this.noticeTimer = setTimeout(() => {
      this.notice = '';
      this.refresh();
    }, NOTICE_MS);
    this.noticeTimer.unref();
  }

  stop(): void {
    clearInterval(this.spinner);
    clearTimeout(this.noticeTimer);
    this.activity = '';
  }
}
