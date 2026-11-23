import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { PromptBuilder } from '@unagent/contracts';

const AGENTS_FILE = 'AGENTS.md';
const AGENTS_MAX_CHARS = 20_000;

export const BASE_PROMPT = [
  'You are a coding agent working inside the user\'s workspace.',
  'Use the provided tools to read, change and test files. Paths are relative to the workspace root.',
  'Every tool call may be denied by the user; when that happens, choose another approach or ask.',
  'A tool result marked "interrupted" may mean the action partially ran; check state before retrying.',
].join('\n');

const readAgentsFile = async (cwd: string): Promise<string | null> => {
  try {
    return (await readFile(join(cwd, AGENTS_FILE), 'utf8')).slice(0, AGENTS_MAX_CHARS);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
};

/** Default system prompt: base instructions plus the workspace AGENTS.md, if present. */
export const defaultPromptBuilder: PromptBuilder = {
  contract: 'prompt@1',
  async build(cwd) {
    const agents = await readAgentsFile(cwd);
    return agents === null ? BASE_PROMPT : `${BASE_PROMPT}\n\n# ${AGENTS_FILE}\n\n${agents}`;
  },
};
