import { createConnection } from 'node:net';
import { emitKeypressEvents, type Key } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import { PROTOCOL_VERSION, LineDecoder, RpcPeer, typedClient } from '@unagent/protocol';
import type { SessionId, SessionSummary } from '@unagent/contracts';
import { selectedRow } from './highlight.ts';
import { isShiftReturn, normalizeKeypress, type NormalizedKey } from './keys.ts';
import { createStyle, type Style } from './style.ts';
import { displayWidth, sanitize, truncate } from './text.ts';

/**
 * The `unagent resume` list: id + first-message summary + place/time, with the
 * same background selection bar as every other list in the TUI.
 */

const WINDOW = 7;

/** Fetches historical sessions over the daemon socket without attaching to one. */
export const fetchSessionSummaries = async (socketPath: string): Promise<SessionSummary[]> => {
  const socket = createConnection(socketPath);
  await new Promise<void>((resolve, reject) => {
    socket.once('connect', () => resolve());
    socket.once('error', reject);
  });
  socket.on('error', () => undefined);
  socket.setEncoding('utf8');
  const peer = new RpcPeer((line) => socket.write(line));
  const decoder = new LineDecoder();
  socket.on('data', (chunk: string) => decoder.push(chunk).forEach((line) => peer.receive(line)));
  try {
    const client = typedClient(peer);
    await client.call('initialize', { protocolVersion: PROTOCOL_VERSION, client: { name: 'unagent-resume' }, capabilities: [] });
    return (await client.call('session.list', {})).sessions;
  } finally {
    socket.end();
    socket.destroy();
  }
};

const timeAgo = (timestamp: number, now: number): string => {
  const seconds = Math.max(0, Math.floor((now - timestamp) / 1000));
  if (seconds < 45) return 'just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(timestamp).toISOString().slice(0, 10);
};

/** Filtering and keyboard selection state, independent of rendering/IO for tests. */
export class SessionPickerState {
  query = '';
  selected = 0;
  offset = 0;
  readonly sessions: readonly SessionSummary[];
  private readonly cwd: string | undefined;

  constructor(sessions: readonly SessionSummary[], cwd?: string) {
    this.sessions = sessions;
    this.cwd = cwd;
  }

  filtered(): SessionSummary[] {
    const needle = this.query.trim().toLowerCase();
    let list = needle === ''
      ? [...this.sessions]
      : this.sessions.filter((session) => `${session.id} ${session.cwd ?? ''} ${session.preview ?? ''}`.toLowerCase().includes(needle));
    // Sessions started in this directory first; the store order (recent activity) survives within each group.
    if (this.cwd !== undefined) {
      list = list.sort((a, b) => Number(b.cwd === this.cwd) - Number(a.cwd === this.cwd));
    }
    return list;
  }

  type(text: string): void {
    this.query += text;
    this.selected = 0;
    this.offset = 0;
  }

  backspace(): void {
    this.query = this.query.slice(0, -1);
    this.selected = 0;
    this.offset = 0;
  }

  move(delta: 1 | -1): void {
    const count = this.filtered().length;
    if (count === 0) return;
    this.selected = (this.selected + delta + count) % count;
    if (this.selected < this.offset) this.offset = this.selected;
    if (this.selected >= this.offset + WINDOW) this.offset = this.selected - WINDOW + 1;
  }

  choice(): SessionSummary | undefined {
    const items = this.filtered();
    return items[Math.min(this.selected, items.length - 1)];
  }
}

/** Pure row rendering; `now` is injectable for stable tests. */
export const renderSessionPicker = (state: SessionPickerState, style: Style, width: number, now = Date.now()): string[] => {
  const items = state.filtered();
  const rows = [style.bold('Resume a session'), style.dim(`  ${items.length} session${items.length === 1 ? '' : 's'} · ↑/↓ choose · Enter resume · type to filter · Esc cancel`)];
  if (state.query !== '') rows.push(style.gray(truncate(`  filter: ${state.query}▏`, width)));
  if (items.length === 0) {
    rows.push(style.dim('  no matching sessions'));
    return rows;
  }
  const offset = Math.min(state.offset, Math.max(0, items.length - WINDOW));
  items.slice(offset, offset + WINDOW).forEach((session, index) => {
    const active = offset + index === state.selected;
    const when = timeAgo(session.updatedAt, now);
    const empty = session.preview === undefined || session.preview === '';
    const preview = empty ? '(empty session)' : sanitize(session.preview ?? '');
    // Reserve the pointer and the trailing relative time so a long preview cannot push either off.
    const timePlain = `· ${when}`;
    const previewBudget = Math.max(10, width - 4 - displayWidth(timePlain) - 4);
    const previewFit = truncate(preview, previewBudget);
    const titlePlain = `${active ? '❯' : ' '} ${previewFit}  ${timePlain}`;
    rows.push(active
      ? selectedRow(titlePlain, width, style)
      : `  ${empty ? style.dim(previewFit) : previewFit}  ${style.gray(timePlain)}`);
    const metaPlain = `    ${session.id}${session.cwd === undefined ? '' : `  · ${sanitize(session.cwd)}`}`;
    rows.push(active ? selectedRow(metaPlain, width, style) : style.gray(truncate(metaPlain, width)));
  });
  const below = items.length - offset - WINDOW;
  if (below > 0) rows.push(style.dim(`  ↓ ${below} more`));
  return rows;
};

type RawInput = Readable & { setRawMode?: (mode: boolean) => unknown; isTTY?: boolean };

export interface PickSessionOptions {
  sessions: readonly SessionSummary[];
  cwd?: string;
  input: RawInput;
  output: Writable;
  color?: boolean;
  columns?: () => number;
}

const HIDE_CURSOR = '\u001b[?25l';
const SHOW_CURSOR = '\u001b[?25h';

type KeyAction = 'cancel' | 'choose' | 'up' | 'down' | 'backspace' | 'type' | 'ignore';

const isCancelKey = (key: NormalizedKey): boolean => key.name === 'escape' || (key.ctrl && key.name === 'c') === true;

/** Maps a normalized key onto one picker action; Shift+Enter is ignored here. */
const keyAction = (key: NormalizedKey): KeyAction => {
  if (isCancelKey(key)) return 'cancel';
  if (key.name === 'return' || key.name === 'enter') return isShiftReturn(key) ? 'ignore' : 'choose';
  if (key.name === 'up' || key.name === 'k') return 'up';
  if (key.name === 'down' || key.name === 'j') return 'down';
  if (key.name === 'backspace') return 'backspace';
  if (key.str !== undefined && !key.ctrl && !key.meta && /^\P{C}+$/u.test(key.str)) return 'type';
  return 'ignore';
};

/** Raw-mode interactive picker; resolves to the chosen id, or null on Esc/Ctrl-C. */
export const pickSession = (options: PickSessionOptions): Promise<SessionId | null> => {
  const { input, output } = options;
  const style = createStyle(options.color ?? ((output as { isTTY?: boolean }).isTTY === true && process.env.NO_COLOR === undefined));
  const width = Math.max(20, (options.columns?.() ?? (output as { columns?: number }).columns ?? 80) - 1);
  const state = new SessionPickerState(options.sessions, options.cwd);
  emitKeypressEvents(input);
  input.setRawMode?.(true);
  input.resume();
  output.write(HIDE_CURSOR);

  return new Promise((resolve) => {
    let done = false;
    let lineCount = 0;
    const erase = (count: number): string => (count > 0 ? `\r\u001b[${count - 1}A\u001b[J` : '');
    const draw = (): void => {
      const lines = renderSessionPicker(state, style, width);
      output.write(erase(lineCount) + lines.join('\r\n'));
      lineCount = lines.length;
    };
    const finish = (id: SessionId | null): void => {
      if (done) return;
      done = true;
      input.off('keypress', onKey);
      if (input.isTTY === true) input.setRawMode?.(false);
      // Stop readline's flowing stdin listener from racing the spawned Rust TUI
      // for the same inherited TTY after the picker resolves.
      input.pause();
      output.write(erase(lineCount) + SHOW_CURSOR);
      resolve(id);
    };
    const onKey = (str: string | undefined, rawKey: Key | undefined): void => {
      const key = normalizeKeypress(str, rawKey);
      switch (keyAction(key)) {
        case 'cancel':
          finish(null);
          break;
        case 'choose':
          finish(state.choice()?.id ?? null);
          break;
        case 'up':
          state.move(-1);
          draw();
          break;
        case 'down':
          state.move(1);
          draw();
          break;
        case 'backspace':
          state.backspace();
          draw();
          break;
        case 'type':
          state.type(sanitize(key.str ?? ''));
          draw();
          break;
        case 'ignore':
          break;
      }
    };
    input.on('keypress', onKey);
    draw();
  });
};
