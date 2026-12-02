import { readFile, rename, writeFile } from 'node:fs/promises';
import type { ModelChoice } from '@unagent/contracts';

/** What `[selected_model]` should say: a `[models.x]` name, or a provider and the id it serves. */
export type SelectedModelWrite = { name: string } | { provider: string; model: string };

/**
 * What to write for a chosen model: a model served by `[providers.x]` is recorded
 * as that provider plus its own id, so discovery names it the same way next start;
 * a `[models.x]` entry is recorded by name.
 */
export const selectedModelTarget = (choice: ModelChoice, providers: readonly string[]): SelectedModelWrite => {
  const id = choice.info?.id;
  return providers.includes(choice.provider) && id !== undefined ? { provider: choice.provider, model: id } : { name: choice.name };
};

const HEADER = /^\[\s*selected_model\s*\]\s*$/;
const NEXT_TABLE = /^\s*\[/;
const INLINE = /^\s*selected_model\s*=/;

/** A TOML basic string; model ids may hold `/` and `.`, so quoting is not optional. */
const quote = (value: string): string => `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

const blockLines = (target: SelectedModelWrite): string[] => ('name' in target
  ? ['[selected_model]', `name = ${quote(target.name)}`]
  : ['[selected_model]', `provider = ${quote(target.provider)}`, `model = ${quote(target.model)}`]);

/**
 * The same file with `[selected_model]` replaced in place. Everything else — the
 * comments, the key order, the other tables — is left exactly as the operator
 * wrote it, which a parse-and-print round trip would not manage.
 */
export const renderSelectedModel = (text: string, target: SelectedModelWrite): string => {
  const next = rewrite(text, target);
  // A file that ended with a newline keeps ending with one, so the same choice is not written twice.
  return text.endsWith('\n') && !next.endsWith('\n') ? `${next}\n` : next;
};

const rewrite = (text: string, target: SelectedModelWrite): string => {
  const lines = text.split('\n');
  const block = blockLines(target);
  const start = lines.findIndex((line) => HEADER.test(line));
  if (start >= 0) {
    let end = start + 1;
    while (end < lines.length && !NEXT_TABLE.test(lines[end] ?? '')) end += 1;
    return [...lines.slice(0, start), ...block, ...lines.slice(end)].join('\n');
  }
  const inline = lines.findIndex((line) => INLINE.test(line));
  if (inline >= 0) return [...lines.slice(0, inline), ...block, ...lines.slice(inline + 1)].join('\n');
  const body = text.replace(/\s*$/, '');
  return `${body === '' ? '' : `${body}\n\n`}${block.join('\n')}\n`;
};

/** Rewrites settings.toml so the next daemon start runs the model this session chose. */
export const writeSelectedModel = async (file: string, target: SelectedModelWrite): Promise<void> => {
  const text = await readFile(file, 'utf8');
  const next = renderSelectedModel(text, target);
  if (next === text) return;
  // Written next to the file and renamed: a half-written settings.toml would stop the daemon.
  const temp = `${file}.tmp-${process.pid}`;
  await writeFile(temp, next, { encoding: 'utf8', mode: 0o600 });
  await rename(temp, file);
};
