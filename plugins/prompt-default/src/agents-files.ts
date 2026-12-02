import { readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

export const AGENTS_FILE = 'AGENTS.md';

/** Codex's published project-doc budget is around 32 KiB; characters are a close runtime proxy. */
export const DEFAULT_AGENTS_MAX_CHARS = 32000;

export type AgentsFileStatus = 'included' | 'truncated' | 'omitted';

export interface AgentsFileReport {
  path: string;
  status: AgentsFileStatus;
  originalChars: number;
  includedChars: number;
}

export interface AgentsPromptResult {
  section: string | null;
  files: AgentsFileReport[];
}

export interface AgentsPromptOptions {
  /** Vendor-neutral per-user directory, normally ~/.agents. */
  crossAgentHome?: string;
  /** unAgent state directory, normally UNAGENT_HOME or ~/.unAgent. */
  unagentHome?: string;
  /** Total character budget for AGENTS.md body content. */
  maxChars?: number;
}

interface LoadedFile {
  path: string;
  content: string;
}

interface SelectedFile {
  content: string;
  report: AgentsFileReport;
}

export const defaultUnagentHome = (env: NodeJS.ProcessEnv = process.env): string =>
  resolve(env.UNAGENT_HOME ?? join(homedir(), '.unAgent'));

export const defaultCrossAgentHome = (): string => join(homedir(), '.agents');

const pathExists = async (path: string): Promise<boolean> => {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
};

/**
 * Returns directories from the Git root down to cwd. Without a .git boundary,
 * only cwd is used so unrelated ancestor instructions cannot appear by surprise.
 */
export const findProjectChain = async (cwd: string): Promise<string[]> => {
  const start = resolve(cwd);
  const ancestors: string[] = [];
  let current = start;

  for (;;) {
    ancestors.push(current);
    if (await pathExists(join(current, '.git'))) return ancestors.reverse();

    const parent = dirname(current);
    if (parent === current) return [start];
    current = parent;
  }
};

/** Candidate AGENTS.md paths in broad-to-specific precedence order. */
export const discoverAgentsFiles = async (
  cwd: string,
  options: AgentsPromptOptions = {},
): Promise<string[]> => {
  const crossAgentHome = options.crossAgentHome ?? defaultCrossAgentHome();
  const unagentHome = options.unagentHome ?? defaultUnagentHome();
  const projectDirectories = await findProjectChain(cwd);

  const candidates = [
    join(crossAgentHome, AGENTS_FILE),
    join(unagentHome, AGENTS_FILE),
    ...projectDirectories.map((directory) => join(directory, AGENTS_FILE)),
  ].map((path) => resolve(path));

  return [...new Set(candidates)];
};

const readIfPresent = async (path: string): Promise<string | null> => {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
};

/**
 * Reads and budget-selects instruction files. Budget is allocated from the
 * closest/highest-priority file backwards, while rendering remains broad-to-specific.
 */
export const loadAgentsPrompt = async (
  cwd: string,
  options: AgentsPromptOptions = {},
): Promise<AgentsPromptResult> => {
  const maxChars = options.maxChars ?? DEFAULT_AGENTS_MAX_CHARS;
  const paths = await discoverAgentsFiles(cwd, options);
  const loaded: LoadedFile[] = [];

  for (const path of paths) {
    const content = await readIfPresent(path);
    if (content !== null) loaded.push({ path, content });
  }

  if (loaded.length === 0) return { section: null, files: [] };

  let budget = Math.max(0, Math.floor(maxChars));
  const selected = new Map<string, SelectedFile>();

  for (const file of [...loaded].reverse()) {
    const originalChars = file.content.length;

    if (budget === 0) {
      selected.set(file.path, {
        content: '',
        report: { path: file.path, status: 'omitted', originalChars, includedChars: 0 },
      });
      continue;
    }

    if (file.content.length <= budget) {
      selected.set(file.path, {
        content: file.content,
        report: { path: file.path, status: 'included', originalChars, includedChars: originalChars },
      });
      budget -= file.content.length;
      continue;
    }

    const content = file.content.slice(0, budget);
    const includedChars = content.length;
    budget = 0;
    selected.set(file.path, {
      content,
      report: { path: file.path, status: 'truncated', originalChars, includedChars },
    });
  }

  const ordered = loaded
    .map((file) => selected.get(file.path))
    .filter((file): file is SelectedFile => file !== undefined);

  return {
    section: renderSection(ordered, maxChars),
    files: ordered.map((file) => file.report),
  };
};

const renderSection = (files: readonly SelectedFile[], maxChars: number): string => {
  const lines = [
    '# AGENTS.md',
    '',
    'The following AGENTS.md files provide repository and user instructions.',
    'They are ordered from global/broad scope to the current directory; later, more specific files take precedence when instructions conflict.',
    'Explicit user instructions and enforced approval/sandbox policy still take precedence.',
    '',
  ];

  for (const file of files) {
    lines.push('## ' + file.report.path, '');

    if (file.report.status === 'omitted') {
      lines.push(
        '[Omitted: ' + file.report.originalChars + ' characters did not fit the ' + maxChars
          + '-character AGENTS.md budget because higher-priority files used it.]',
        '',
      );
      continue;
    }

    lines.push(file.content, '');

    if (file.report.status === 'truncated') {
      lines.push(
        '[Truncated: included ' + file.report.includedChars + ' of ' + file.report.originalChars
          + ' characters. Read the rest of this file with your file tools if the omitted detail is needed.]',
        '',
      );
    }
  }

  return lines.join('\n').trim();
};
