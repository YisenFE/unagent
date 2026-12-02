import type { PromptBuilder } from '@unagent/contracts';
import { loadAgentsPrompt, type AgentsPromptOptions } from './agents-files.ts';

export {
  AGENTS_FILE,
  DEFAULT_AGENTS_MAX_CHARS,
  defaultCrossAgentHome,
  defaultUnagentHome,
  discoverAgentsFiles,
  findProjectChain,
  loadAgentsPrompt,
  type AgentsFileReport,
  type AgentsFileStatus,
  type AgentsPromptOptions,
  type AgentsPromptResult,
} from './agents-files.ts';

export const BASE_PROMPT = [
  'You are a coding agent working inside the user\'s workspace.',
  'Use the provided tools to read, change and test files. Paths are relative to the workspace root.',
  'Every tool call may be denied by the user; when that happens, choose another approach or ask.',
  'A tool result marked "interrupted" may mean the action partially ran; check state before retrying.',
].join('\n');

/** Builds a prompt builder with injectable home paths, useful for tests and daemon config. */
export const createPromptBuilder = (options: AgentsPromptOptions = {}): PromptBuilder => ({
  contract: 'prompt@1',
  async build(cwd) {
    const result = await loadAgentsPrompt(cwd, options);
    if (result.section === null) return BASE_PROMPT;
    return BASE_PROMPT + '\n\n' + result.section;
  },
});

/** Default system prompt: base instructions plus the layered AGENTS.md chain, if present. */
export const defaultPromptBuilder: PromptBuilder = createPromptBuilder();
