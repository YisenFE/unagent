import { execSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';

// Lightweight subset of flow-web's .agents-flow/scripts/check.js. It guards
// knowledge-base drift: markdown links, runnable vitest targets and doc paths
// referenced from code comments must resolve. Prose mentions of removed or
// historical paths are intentionally not checked.

const root = process.cwd();

const tracked = execSync('git ls-files', { cwd: root, encoding: 'utf8' })
  .split('\n')
  .map((line) => line.trim())
  .filter(Boolean);

const violations: string[] = [];
let links = 0;
let commands = 0;
let pointers = 0;

const external = /^(https?:|mailto:|tel:|git\+|#)/i;
const pathToken = /[A-Za-z0-9_@./-]+/g;

function resolveTarget(fromFile: string, target: string): string {
  const withoutHash = target.split('#')[0] ?? '';
  const clean = (withoutHash.split('?')[0] ?? '').trim();
  if (clean === '') return '';
  if (isAbsolute(clean)) return join(root, clean.replace(/^\/+/, ''));
  return resolve(dirname(join(root, fromFile)), clean);
}

function checkMarkdown(file: string, text: string): void {
  const link = /\[[^\]]*\]\(([^)]+)\)/g;
  let match: RegExpExecArray | null;
  while ((match = link.exec(text)) !== null) {
    const target = (match[1] ?? '').trim().split(/\s+/)[0] ?? '';
    if (external.test(target)) continue;
    const resolved = resolveTarget(file, target);
    if (!resolved) continue;
    links += 1;
    if (!existsSync(resolved)) violations.push(file + ': broken markdown link -> ' + target);
  }

  const lines = text.split('\n');
  lines.forEach((line, index) => {
    if (!/vitest\s+run\b/.test(line)) return;
    const command = /vitest\s+run\b([^\n]*)/.exec(line);
    if (!command) return;
    const tokens = (command[1] ?? '').match(pathToken) ?? [];
    for (const token of tokens) {
      if (!token.includes('/') && !token.endsWith('.ts')) continue;
      if (token.startsWith('-')) continue;
      const target = isAbsolute(token) ? join(root, token.replace(/^\/+/, '')) : resolve(root, token);
      commands += 1;
      if (!existsSync(target)) {
        violations.push(file + ':' + (index + 1) + ': missing vitest target -> ' + token);
      }
    }
  });
}

function checkCodePointers(file: string, text: string): void {
  if (!/\.(ts|tsx|rs|js|mjs)$/.test(file)) return;
  const pointer = /\.agents\/[A-Za-z0-9._/-]+\.md/g;
  let match: RegExpExecArray | null;
  while ((match = pointer.exec(text)) !== null) {
    const ref = match[0];
    // Template/placeholder references are not real anchors.
    if (/NNNN|<[^>]+>|\*/.test(ref)) continue;
    pointers += 1;
    if (!existsSync(join(root, ref))) violations.push(file + ': missing doc pointer -> ' + ref);
  }
}

for (const file of tracked) {
  const text = readFileSync(join(root, file), 'utf8');
  if (file.endsWith('.md')) checkMarkdown(file, text);
  else checkCodePointers(file, text);
}

if (violations.length > 0) {
  console.error('check:docs failed with ' + violations.length + ' violation(s):');
  for (const violation of violations) console.error('  ' + violation);
  process.exit(1);
}

console.log(
  'check:docs ok - ' + links + ' markdown links, ' + commands + ' vitest targets, ' + pointers + ' code doc pointers verified',
);
