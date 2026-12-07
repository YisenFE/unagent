import { randomBytes } from 'node:crypto';

export const nowIso = (now: number = Date.now()): string => new Date(now).toISOString();
export const newId = (prefix: 'mem' | 'prop' | 'rec' | 'job' | 'note'): string =>
  `${prefix}_${Date.now().toString(36)}${randomBytes(8).toString('hex')}`;
const ID_PATTERN = /^(mem|prop|rec|job|note)_[A-Za-z0-9_-]{6,120}$/;
export const assertDomainId = (id: string): string => {
  if (!ID_PATTERN.test(id)) throw new Error(`invalid memory id: ${id}`);
  return id;
};
const SAFE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;
export const safeSegment = (value: string): string => {
  if (!SAFE_SEGMENT.test(value) || value === '..' || value.includes('..')) throw new Error(`unsafe segment: ${value}`);
  return value;
};
export const slugify = (text: string, max = 48): string => {
  const slug = text.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'').slice(0,max).replace(/-+$/g,'');
  return slug || 'note';
};
export const truncateChars = (text: string, maxChars: number): string => {
  if (text.length <= maxChars || maxChars <= 20) return text.slice(0, maxChars);
  const marker = '\n…[truncated]…';
  const budget = maxChars - marker.length;
  const boundary = text.lastIndexOf('\n', Math.floor(budget * 0.85));
  const cut = boundary > budget * 0.4 ? boundary : budget;
  return `${text.slice(0, cut).trimEnd()}${marker}`.slice(0, maxChars);
};
export const redactSecrets = (input: string): string => {
  let text = input;
  text = text.replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[REDACTED_PRIVATE_KEY]');
  text = text.replace(/\b(sk|pk|ghp|gho|ghu|ghs|ghr|github_pat|xox[baprs]|AIza)[-_][A-Za-z0-9_-]{12,}\b/g, '[REDACTED_TOKEN]');
  text = text.replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+:[^\s/@]+@/gi, '$1[REDACTED_CREDENTIALS]@');
  text = text.replace(/(authorization\s*[:=]\s*)(?:bearer|basic|token)?\s*[A-Za-z0-9\-._~+/]+=*/gi, '$1[REDACTED]');
  text = text.replace(/((?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|secret|password|passwd|pwd|credential|auth[_-]?token)[A-Z0-9_]*\s*[:=]\s*)(["']?)([^\s"']+)\2/gi, '$1$2[REDACTED]$2');
  return text;
};
const LATIN = /[a-z0-9_][a-z0-9_./-]{1,}/g;
const CJK = /[\u4e00-\u9fff]+/g;
export const tokenize = (value: string): string[] => {
  const lower = value.toLowerCase();
  const tokens = new Set<string>();
  for (const word of lower.match(LATIN) ?? []) {
    tokens.add(word);
    for (const part of word.split(/[./_-]+/).filter(Boolean)) if (part.length >= 2) tokens.add(part);
  }
  for (const run of lower.match(CJK) ?? []) {
    for (const char of run) tokens.add(char);
    for (let i = 0; i < run.length - 1; i += 1) tokens.add(run.slice(i, i + 2));
  }
  return [...tokens];
};
