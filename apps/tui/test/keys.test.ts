import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { RawInput, type InputHandlers } from '../src/input.ts';
import { isShiftReturn, normalizeKeypress } from '../src/keys.ts';

const key = (sequence: string) => ({ sequence }) as Parameters<typeof normalizeKeypress>[1];

describe('CSI-u key normalization', () => {
  it('reads Shift+Enter from its kitty/CSI-u sequence', () => {
    const normalized = normalizeKeypress(undefined, key('\u001b[13;2u'));
    expect(normalized.name).toBe('return');
    expect(normalized.shift).toBe(true);
    expect(isShiftReturn(normalized)).toBe(true);
  });

  it('keeps plain Enter unshifted', () => {
    const normalized = normalizeKeypress('\r', { name: 'return', sequence: '\r' } as never);
    expect(normalized.name).toBe('return');
    expect(normalized.shift).toBe(false);
    expect(isShiftReturn(normalized)).toBe(false);
  });

  it('decodes Ctrl+C encoded as CSI-u so exit handling still works', () => {
    const normalized = normalizeKeypress(undefined, key('\u001b[99;5u'));
    expect(normalized.name).toBe('c');
    expect(normalized.ctrl).toBe(true);
  });

  it('passes ordinary keys through untouched', () => {
    const normalized = normalizeKeypress('x', { name: 'x' } as never);
    expect(normalized).toMatchObject({ name: 'x', str: 'x', ctrl: false, shift: false });
  });
});

const mockHandlers = (overrides: Partial<InputHandlers> = {}): InputHandlers =>
  ({
    submit: vi.fn(),
    menuOpen: () => false,
    menu: vi.fn(),
    interrupt: vi.fn(),
    eof: vi.fn(),
    approvalPending: () => false,
    approval: vi.fn(),
    panelOpen: () => false,
    panel: vi.fn(),
    pickerOpen: () => false,
    picker: vi.fn(),
    openPicker: () => false,
    changed: vi.fn(),
    ...overrides,
  }) as InputHandlers;

describe('Shift+Enter in the raw input', () => {
  it('inserts a newline for CSI-u Shift+Enter instead of submitting', () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const handlers = mockHandlers();
    const raw = new RawInput(input, output, handlers);
    input.write('ab');
    input.write('\u001b[13;2u');
    input.write('c');
    expect(raw.editor.text).toBe('ab\nc');
    expect(handlers.submit).not.toHaveBeenCalled();
    raw.close();
  });

  it('still inserts a newline while the slash-command menu is open', () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const handlers = mockHandlers({ menuOpen: () => true });
    const raw = new RawInput(input, output, handlers);
    input.write('/mo');
    input.write('\u001b[13;2u');
    expect(raw.editor.text).toBe('/mo\n');
    expect(handlers.menu).not.toHaveBeenCalled();
    raw.close();
  });

  it('Option/Alt+Return also inserts a newline as a terminal fallback', () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const handlers = mockHandlers();
    const raw = new RawInput(input, output, handlers);
    input.write('x');
    input.write('\u001b\r');
    expect(raw.editor.text).toBe('x\n');
    expect(handlers.submit).not.toHaveBeenCalled();
    raw.close();
  });

  it('plain Return submits the buffer', () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const handlers = mockHandlers();
    const raw = new RawInput(input, output, handlers);
    input.write('hello');
    input.write('\r');
    expect(handlers.submit).toHaveBeenCalledWith('hello');
    expect(raw.editor.text).toBe('');
    raw.close();
  });
});
