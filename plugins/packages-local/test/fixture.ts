import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const sh = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const files = async (root: string, tree: Record<string, string>): Promise<void> => {
  for (const [path, body] of Object.entries(tree)) {
    await mkdir(join(root, path, '..'), { recursive: true });
    await writeFile(join(root, path), body);
  }
};
const repo = async (dir: string, tree: Record<string, string>): Promise<string> => {
  await files(dir, tree);
  sh(dir, 'init', '-q', '-b', 'main');
  sh(dir, '-c', 'user.email=t@t', '-c', 'user.name=t', 'add', '.');
  sh(dir, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init');
  return sh(dir, 'rev-parse', 'HEAD');
};

/** A marketplace with a path package, a package in another git repo pinned to a commit, and an npm entry. */
export const fixture = async () => {
  const base = await mkdtemp(join(tmpdir(), 'unagent-pkg-'));
  const remoteSha = await repo(join(base, 'remote'), { 'SKILL.md': '---\nname: lint-fix\ndescription: Fixes lint warnings.\n---\nRun the linter.\n' });
  const market = {
    name: 'test-market',
    plugins: [
      { name: 'notes', description: 'Note helpers', source: './plugins/notes' },
      { name: 'lint', description: 'Lint skill', source: { source: 'url', url: `file://${join(base, 'remote')}`, sha: remoteSha } },
      { name: 'npm-thing', source: { source: 'npm', package: 'x' } },
    ],
  };
  await repo(join(base, 'market'), {
    '.claude-plugin/marketplace.json': JSON.stringify(market),
    'plugins/notes/.claude-plugin/plugin.json': JSON.stringify({ name: 'notes', description: 'Note helpers' }),
    'plugins/notes/skills/summarize/SKILL.md': '---\nname: summarize\ndescription: Summarizes notes.\n---\nSummarize.\n',
    'plugins/notes/commands/today.md': '---\ndescription: Notes for today\nargument-hint: <topic>\n---\nWrite notes about $ARGUMENTS.\n',
    'plugins/notes/hooks/hooks.json': '{}',
    'plugins/notes/.mcp.json': JSON.stringify({ mcpServers: {
      'notes-mcp': { command: 'npx', args: ['-y', 'notes-server'], env: { LOG: 'debug' } },
      'notes-http': { type: 'http', url: 'https://example.test/mcp' },
      'needs-token': { url: 'https://example.test/mcp', headers: { Authorization: 'Bearer ${NOTES_TOKEN}' } },
    } }),
  });
  return { base, home: join(base, 'home'), market: join(base, 'market'), remoteSha };
};

