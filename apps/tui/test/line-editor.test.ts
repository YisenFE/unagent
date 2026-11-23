import { describe, expect, it } from 'vitest';
import { LineEditor, applyEditKey } from '../src/index.ts';

const key = (name: string, mods: { ctrl?: boolean; meta?: boolean } = {}) => ({ name, ctrl: false, meta: false, shift: false, ...mods });

const type = (editor: LineEditor, text: string): void => {
  for (const char of text) applyEditKey(editor, char, undefined);
};

describe('LineEditor', () => {
  it('deletes exactly one visible character per backspace, including CJK and emoji', () => {
    const editor = new LineEditor();
    type(editor, 'ab你好👨‍👩‍👧é');
    const seen: string[] = [];
    while (editor.text !== '') {
      applyEditKey(editor, undefined, key('backspace'));
      seen.push(editor.text);
    }
    expect(seen).toEqual(['ab你好👨‍👩‍👧', 'ab你好', 'ab你', 'ab', 'a', '']);
    applyEditKey(editor, undefined, key('backspace'));
    expect(editor).toMatchObject({ text: '', cursor: 0 });
  });

  it('edits in the middle with arrows, Ctrl-A/E, Ctrl-W, Ctrl-U and Ctrl-K', () => {
    const editor = new LineEditor();
    type(editor, 'hello wide 世界');
    applyEditKey(editor, undefined, key('left'));
    applyEditKey(editor, undefined, key('left'));
    type(editor, '新');
    expect(editor.text).toBe('hello wide 新世界');
    applyEditKey(editor, undefined, key('w', { ctrl: true }));
    expect(editor.text).toBe('hello wide 世界');
    applyEditKey(editor, undefined, key('w', { ctrl: true }));
    expect(editor.text).toBe('hello 世界');
    applyEditKey(editor, undefined, key('a', { ctrl: true }));
    applyEditKey(editor, undefined, key('k', { ctrl: true }));
    expect(editor.text).toBe('');
    type(editor, 'abc');
    applyEditKey(editor, undefined, key('left'));
    applyEditKey(editor, undefined, key('u', { ctrl: true }));
    expect(editor).toMatchObject({ text: 'c', cursor: 0 });
  });

  it('recalls history with up/down and keeps the unsent draft', () => {
    const editor = new LineEditor();
    type(editor, 'first');
    editor.take();
    type(editor, 'second');
    editor.take();
    type(editor, 'draft');
    applyEditKey(editor, undefined, key('up'));
    expect(editor.text).toBe('second');
    applyEditKey(editor, undefined, key('up'));
    expect(editor.text).toBe('first');
    applyEditKey(editor, undefined, key('down'));
    applyEditKey(editor, undefined, key('down'));
    expect(editor.text).toBe('draft');
  });

  it('drops escape sequences and control characters from typed or pasted text', () => {
    const editor = new LineEditor();
    applyEditKey(editor, '\u001b[2Jok\u0007', undefined);
    expect(editor.text).toBe('ok');
  });
});
