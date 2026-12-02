import { describe, expect, it } from 'vitest';
import { buildView } from '../src/view.ts';
import { createStyle } from '../src/style.ts';
import { emptyStatus } from '../src/status.ts';

const state = (presentation: 'native' | 'code' | 'auto' | undefined) => ({
  running: false,
  frame: 0,
  approval: null,
  text: '',
  cursor: 0,
  status: { ...emptyStatus(), ...(presentation === undefined ? {} : { presentation }) },
  sessionId: undefined,
  cwd: '/w',
  notice: '',
  menu: null,
});

describe('code mode divider', () => {
  it('labels the top rule only in code presentation', () => {
    const style = createStyle(false);
    const codeRows = buildView(state('code'), style, 60).rows;
    expect(codeRows[0]).toContain('code mode');
    expect(codeRows[0]).not.toContain('code mode auto');

    const nativeRows = buildView(state('native'), style, 60).rows;
    expect(nativeRows[0]).not.toContain('code mode');

    const autoRows = buildView(state('auto'), style, 60).rows;
    expect(autoRows[0]).toContain('code mode auto');

    const defaultRows = buildView(state(undefined), style, 60).rows;
    expect(defaultRows[0]).not.toContain('code mode');
  });
});
