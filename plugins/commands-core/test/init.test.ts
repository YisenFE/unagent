import type { CommandContext } from '@unagent/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CORE_COMMANDS,
  initCommand as indexedInitCommand,
  KNOWLEDGE_INIT_PROMPT as indexedPrompt,
} from '../src/index.ts';
import { initCommand, KNOWLEDGE_INIT_PROMPT } from '../src/init.ts';

const submit = vi.fn(async (_text: string): Promise<void> => undefined);

/** Only `args` and `session.submit` are exercised by `/init`. */
const context = (args: string): CommandContext =>
  ({ args, session: { submit } }) as unknown as CommandContext;

beforeEach(() => {
  submit.mockClear();
});

describe('/init command', () => {
  it('exposes the expected slash-command metadata', () => {
    expect(initCommand.name).toBe('init');
    expect(initCommand.aliases).toEqual(['knowledge-init']);
    expect(initCommand.selection).toBe('run');
    expect(initCommand.argumentHint).toBe('[focus]');
    expect(initCommand.description).toContain('AGENTS.md');
    expect(initCommand.description).toContain('.agents/');
  });

  it('submits the knowledge harness prompt by default and returns no client actions', async () => {
    const result = await initCommand.run(context(''));

    expect(submit).toHaveBeenCalledTimes(1);
    expect(submit).toHaveBeenCalledWith(KNOWLEDGE_INIT_PROMPT);
    expect(result).toEqual({ actions: [] });
  });

  it('covers the routed layout, compatibility links and knowledge rules', () => {
    const requiredSnippets = [
      // Investigation and real commands.
      'package.json',
      'pnpm-workspace',
      'CI',
      'never invent scripts',
      // Merge, never a parallel tree.
      'Merge with existing knowledge',
      'Never create a parallel knowledge base',
      // Default routed layout.
      'AGENTS.md',
      '120-220',
      '.agents/CONTRIBUTING.md',
      '.agents/domains/<area>/index.md',
      '.agents/runbooks/',
      '.agents/adr/NNNN-slug.md',
      '.agents/contexts',
      'Do not create empty directories',
      // Cross-vendor compatibility.
      'unAgent natively discovers and layers AGENTS.md',
      'relative symlink to AGENTS.md',
      '@AGENTS.md',
      'must never be silently overwritten',
      // Knowledge rules.
      'One fact, one home. Link, never copy',
      'Progressive disclosure',
      'Route by touched path first',
      'verifiable anchor',
      'present tense',
      'hard to reverse',
      'surprising',
      'real trade-off',
      'follows the repository',
      // Closing verification.
      'relative links resolve',
      'whitespace',
    ];
    for (const snippet of requiredSnippets) {
      expect(KNOWLEDGE_INIT_PROMPT).toContain(snippet);
    }
  });

  it('directs non-trivial repositories to use parallel subagents and a reviewer', () => {
    expect(KNOWLEDGE_INIT_PROMPT).toContain('Use parallel agents for non-trivial repositories');
    expect(KNOWLEDGE_INIT_PROMPT).toMatch(/parallel/i);
    expect(KNOWLEDGE_INIT_PROMPT).toMatch(/subagent/i);
    expect(KNOWLEDGE_INIT_PROMPT).toMatch(/reviewer/i);
    expect(KNOWLEDGE_INIT_PROMPT).toContain('Do not have multiple agents edit the root concurrently');
    expect(KNOWLEDGE_INIT_PROMPT).toContain('Close temporary research/reviewer agents');
    expect(KNOWLEDGE_INIT_PROMPT).toContain('A small repository can be handled directly');

    const researchIndex = KNOWLEDGE_INIT_PROMPT.indexOf(
      'dispatch parallel read-only research subagents',
    );
    const reviewerIndex = KNOWLEDGE_INIT_PROMPT.indexOf('Then dispatch a reviewer subagent');
    expect(researchIndex).toBeGreaterThanOrEqual(0);
    expect(reviewerIndex).toBeGreaterThanOrEqual(0);
    expect(reviewerIndex).toBeGreaterThan(researchIndex);
  });

  it('appends a trimmed Requested focus section after the base prompt', async () => {
    const result = await initCommand.run(context('  approval and sandbox boundaries  '));

    expect(result).toEqual({ actions: [] });
    expect(submit).toHaveBeenCalledTimes(1);
    const submitted = submit.mock.calls[0]?.[0];
    expect(submitted).toBe(
      `${KNOWLEDGE_INIT_PROMPT}\n\n## Requested focus\n\napproval and sandbox boundaries`,
    );
  });

  it('submits the base prompt when args are only whitespace', async () => {
    await initCommand.run(context('   \n\t '));
    expect(submit).toHaveBeenCalledTimes(1);
    expect(submit.mock.calls[0]?.[0]).toBe(KNOWLEDGE_INIT_PROMPT);
  });

  it('is re-exported from the plugin index and registered in CORE_COMMANDS right after exit', () => {
    expect(indexedInitCommand).toBe(initCommand);
    expect(indexedPrompt).toBe(KNOWLEDGE_INIT_PROMPT);

    const names = CORE_COMMANDS.map((command) => command.name);
    expect(names).toContain('init');
    expect(names.indexOf('init')).toBe(names.indexOf('exit') + 1);
  });
});
