import type { ModelRequest } from '@unagent/contracts';

/**
 * Structured checkpoint prompt. The shape follows what long coding tasks need
 * after compaction: goal, decisions, concrete changes, state, next steps.
 */
export const SUMMARY_INSTRUCTIONS = [
  'You are compacting an AI coding agent\'s earlier conversation into a checkpoint it will continue from.',
  'Write the summary in the same language as the conversation (default: Chinese when the user writes Chinese).',
  'Be dense and concrete; omit greetings, narration and repeated tool output.',
  'Preserve exact identifiers: file paths, function/package names, commands, error strings, branch names and numbers.',
  'Never invent facts. If something is unknown or failed, say so explicitly.',
  '',
  'Use exactly these sections:',
  '## 目标 (Goal)',
  'The current objective and any explicit constraints from the user.',
  '## 决策与约定 (Decisions)',
  'Design choices, agreed approach and rejected alternatives with the reason.',
  '## 已完成与改动 (Done / changes)',
  'Completed work and concrete file changes (paths + what changed).',
  '## 当前状态 (State)',
  'What is verified working, test/build results, and any running process.',
  '## 待办与下一步 (Next steps)',
  'Ordered remaining steps, including the immediate next action.',
  '## 风险与阻塞 (Risks / blockers)',
  'Open questions, errors not yet resolved, and sensitive caveats.',
].join('\n');

/** Builds the summarizer request. No tools: the model only condenses. */
export const buildSummaryRequest = (messages: ModelRequest['messages']): ModelRequest => ({
  system: SUMMARY_INSTRUCTIONS,
  messages,
  tools: [],
});
