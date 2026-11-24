const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

const decode = (text: string): string =>
  text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code: string) => {
    if (code.startsWith('#x') || code.startsWith('#X')) return String.fromCodePoint(Number.parseInt(code.slice(2), 16) || 0xfffd);
    if (code.startsWith('#')) return String.fromCodePoint(Number.parseInt(code.slice(1), 10) || 0xfffd);
    return ENTITIES[code.toLowerCase()] ?? whole;
  });

const BLOCK = /<\/?(?:p|div|section|article|header|footer|nav|main|aside|ul|ol|table|tr|h[1-6]|pre|blockquote|form|hr)\b[^>]*>/gi;

/**
 * Readable text from HTML without a parser: drops scripts, styles and
 * comments, keeps link targets, turns block elements into line breaks and
 * list items into bullets. Good enough for documentation pages; not a
 * renderer.
 */
export const htmlToText = (html: string): string =>
  decode(
    html
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<(script|style|noscript|template|svg|head)\b[\s\S]*?<\/\1\s*>/gi, '')
      .replace(/<a\b[^>]*\bhref\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a\s*>/gi, (_whole, href: string, label: string) => `${label} (${href})`)
      .replace(/<li\b[^>]*>/gi, '\n- ')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(BLOCK, '\n\n')
      .replace(/<[^>]+>/g, ''),
  )
    .replace(/[ \t\f\v\r]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
