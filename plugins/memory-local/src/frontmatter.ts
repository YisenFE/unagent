export interface MarkdownDocument<M> {
  meta: M;
  body: string;
}

const OPEN = '---\n';
const CLOSE = '\n---\n';

export const serializeMarkdown = <M extends object>(meta: M, body: string): string =>
  `---\n${JSON.stringify(meta, null, 2)}\n---\n\n${body.trim()}\n`;

export const parseMarkdown = <M>(text: string, guard: (value: unknown) => value is M): MarkdownDocument<M> => {
  if (!text.startsWith(OPEN)) throw new Error('missing JSON frontmatter');
  const closeIndex = text.indexOf(CLOSE, OPEN.length);
  if (closeIndex < 0) throw new Error('unterminated frontmatter');
  const jsonText = text.slice(OPEN.length - 1, closeIndex + 1).trim();
  const meta: unknown = JSON.parse(jsonText);
  if (!guard(meta)) throw new Error('invalid frontmatter metadata');
  const body = text.slice(closeIndex + CLOSE.length).trim();
  return { meta, body };
};
