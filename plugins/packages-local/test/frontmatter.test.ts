import { describe, expect, it } from 'vitest';
import { parseFrontmatter } from '../src/frontmatter.ts';

describe('parseFrontmatter', () => {
  it('reads scalars, quotes, booleans, maps and folded blocks', () => {
    const { data, body } = parseFrontmatter([
      '---', 'name: pdf-processing', 'description: "Extract text: tables and forms"', 'user-invocable: true',
      'metadata:', '  author: example-org', '  version: "1.0"', 'notes: >', '  first line', '  second line', '---', '# Body', '',
    ].join('\n'));
    expect(data).toEqual({
      name: 'pdf-processing', description: 'Extract text: tables and forms', 'user-invocable': true,
      metadata: { author: 'example-org', version: '1.0' }, notes: 'first line second line',
    });
    expect(body).toBe('# Body\n');
  });

  it('treats a file without frontmatter as all body', () => {
    expect(parseFrontmatter('# Title\ntext')).toEqual({ data: {}, body: '# Title\ntext' });
  });
});
