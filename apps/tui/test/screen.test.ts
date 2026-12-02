import { describe, expect, it } from 'vitest';
import { Writable } from 'node:stream';
import { LineEditor, Screen, applyEditKey, buildView, createStyle, emptyStatus, layoutInput, statusRows } from '../src/index.ts';
import { VirtualTerminal } from './vt.ts';

const COLUMNS = 24;
const WIDTH = COLUMNS - 1;
const style = createStyle(false);
const RULE = '─'.repeat(WIDTH);
const EXTRA = { sessionId: undefined, cwd: '/w', notice: '' };
/** Status rows as the virtual terminal shows them (trailing spaces trimmed). */
const STATUS = statusRows(emptyStatus(), EXTRA, style, WIDTH).map((row) => row.replace(/\s+$/, ''));

/** Screen + editor wired like the app, rendering into a virtual terminal. */
const setup = () => {
  const vt = new VirtualTerminal(COLUMNS);
  const out = new Writable({
    write(chunk: Buffer, _encoding, done) {
      vt.write(chunk.toString('utf8'));
      done();
    },
  });
  const screen = new Screen(out, true, () => COLUMNS);
  const editor = new LineEditor();
  screen.setLive(() => buildView({ running: false, frame: 0, approval: null, text: editor.text, cursor: editor.cursor, status: emptyStatus(), menu: null, ...EXTRA }, style, screen.width));
  const press = (str: string | undefined, name?: string): void => {
    applyEditKey(editor, str, name === undefined ? undefined : { name, ctrl: false, meta: false, shift: false });
    screen.refresh();
  };
  return { vt, screen, editor, press };
};

const inputRows = (vt: VirtualTerminal): string[] => {
  const rows = vt.screen();
  const first = rows.findIndex((row) => row.startsWith('❯'));
  return rows.slice(first, rows.indexOf(RULE, first));
};

describe('Screen + input box', () => {
  it('leaves no residue after deleting wrapped CJK input character by character', () => {
    const { vt, editor, press } = setup();
    for (const char of '这是一段很长的中文输入会换行到第二行和第三行abc') press(char);
    expect(inputRows(vt).length).toBeGreaterThan(2);
    while (editor.text !== '') press(undefined, 'backspace');
    expect(inputRows(vt)).toEqual(['❯']);
    expect(vt.screen()).toEqual([RULE, '❯', RULE, ...STATUS]);
  });

  it('keeps scrollback intact and the input box below it while text streams in', () => {
    const { vt, screen, press } = setup();
    for (const char of 'typing') press(char);
    screen.print('❯ question');
    screen.stream('first line\nsecond ');
    screen.stream('part');
    expect(vt.screen().slice(0, 3)).toEqual(['❯ question', 'first line', 'second part']);
    screen.endStream();
    screen.print('⏺ tool');
    const rows = vt.screen();
    expect(rows.slice(0, 4)).toEqual(['❯ question', 'first line', 'second part', '⏺ tool']);
    expect(rows.slice(4)).toEqual([RULE, '❯ typing', RULE, ...STATUS]);
  });

  it('replaces the unfinished streamed line via setPartial', () => {
    const { vt, screen } = setup();
    screen.stream('first draft');
    screen.setPartial('replaced tail');
    const painted = vt.screen().join('\n');
    expect(painted).toContain('replaced tail');
    expect(painted).not.toContain('first draft');
  });

  it('replays setPartial calls held during hold()', () => {
    const { vt, screen } = setup();
    screen.hold();
    screen.setPartial('held partial');
    screen.release();
    expect(vt.screen().join('\n')).toContain('held partial');
  });

  it('drops a redrawable setPartial snapshot instead of committing it when printing', () => {
    const { vt, screen } = setup();
    screen.setPartial('draft block');
    screen.print('final block');
    const painted = vt.screen().join('\n');
    expect(painted).toContain('final block');
    // The snapshot is a preview the renderer repaints; committing it would show it twice.
    expect(painted).not.toContain('draft block');
  });

  it('commits several rows in one call and drops the redrawable snapshot', () => {
    const { vt, screen } = setup();
    screen.setPartial('draft block');
    screen.printRows(['row one', 'row two']);
    const painted = vt.screen().join('\n');
    expect(painted).toContain('row one\nrow two');
    expect(painted).not.toContain('draft block');
  });

  it('still commits raw streamed text when printing afterwards', () => {
    const { vt, screen } = setup();
    screen.stream('unfinished line');
    screen.print('next row');
    expect(vt.screen().join('\n')).toContain('unfinished line\nnext row');
  });

  it('places the cursor after the character it follows, across wide characters and wraps', () => {
    const width = 10;
    expect(layoutInput('❯ ', '  ', '你好', 2, width)).toEqual({ rows: ['❯ 你好'], cursorRow: 0, cursorCol: 6 });
    const wrapped = layoutInput('❯ ', '  ', '一二三四五', 5, width);
    expect(wrapped.rows).toEqual(['❯ 一二三四', '  五']);
    expect(wrapped).toMatchObject({ cursorRow: 1, cursorCol: 4 });
    expect(layoutInput('❯ ', '  ', '一二三四', 4, width)).toMatchObject({ rows: ['❯ 一二三四', '  '], cursorRow: 1, cursorCol: 2 });
  });
});
