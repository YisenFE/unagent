import { describe, expect, it } from 'vitest';
import { buildView, createStyle, emptyStatus } from '../src/index.ts';

const style = createStyle(false);

describe('run_script approval', () => {
  it('shows the purpose, declared tools and source', () => {
    const args = { purpose: 'count TODOs', tools: ['grep', 'read_file'], source: "export default async ({ call }) => {\n  return call('grep', { pattern: 'TODO' });\n};" };
    const view = buildView({
      running: false, frame: 0, text: '', cursor: 0, status: emptyStatus(), menu: null, sessionId: undefined, cwd: '/w', notice: '',
      approval: { requestId: 'r1', name: 'run_script', args, selected: 0 } as never,
    } as never, style, 100);
    const text = view.rows.join('\n');
    expect(text).toContain('purpose count TODOs');
    expect(text).toContain('tools   grep, read_file');
    expect(text).toContain("│   return call('grep', { pattern: 'TODO' });");
  });
});
