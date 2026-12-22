import type { PromptSectionInput } from '@unagent/contracts';
import type { MemoryLocalConfig } from './config.ts';
import type { EntryStore } from './entry-store.ts';
import { deriveProject } from './project.ts';
import type { SafeFs } from './safe-fs.ts';
import { renderMemorySection, type SectionInput } from './summary.ts';

export interface SectionDeps {
  fs: SafeFs;
  entries: EntryStore;
  config: MemoryLocalConfig;
}

const readSectionInput = async (deps: SectionDeps, cwd: string): Promise<SectionInput | null> => {
  if (deps.config.mode === 'off' || !deps.config.useMemories) return null;
  const project = await deriveProject(cwd);
  const [userSummary, projectSummary, allEntries] = await Promise.all([
    deps.fs.readText(['USER_SUMMARY.md']).catch(() => null),
    // Home, filesystem root, and temp are too broad to act as one project.
    // Their auto-generated summaries remain on disk for explicit retrieval but
    // do not enter the always-on prompt.
    project.broad ? Promise.resolve(null) : deps.fs.readText(['projects', project.projectKey, 'PROJECT_SUMMARY.md']).catch(() => null),
    deps.entries.list(),
  ]);
  const active = allEntries
    .filter((entry) => entry.status === 'active')
    .filter((entry) => entry.scope === 'user' || (!project.broad && entry.projectKey === project.projectKey))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return {
    userSummary: userSummary?.trim() ? userSummary : null,
    projectSummary: projectSummary?.trim() ? projectSummary : null,
    projectName: project.projectName,
    entries: active,
    userMaxChars: deps.config.userMaxChars,
    projectMaxChars: deps.config.projectMaxChars,
    maxSectionChars: deps.config.maxSectionChars,
  };
};

/** Whether everything `shown` says still holds in `now`; entries added since do not count. */
const onlyAdded = (shown: SectionInput, now: SectionInput): boolean => {
  if (shown.userSummary !== now.userSummary || shown.projectSummary !== now.projectSummary || shown.maxSectionChars !== now.maxSectionChars) return false;
  const current = new Map(now.entries.map((entry) => [entry.id, entry]));
  return shown.entries.every((entry) => {
    const match = current.get(entry.id);
    return match !== undefined && match.title === entry.title && match.description === entry.description;
  });
};

interface Shown {
  epoch: number | undefined;
  input: SectionInput;
  text: string;
}

/** Far above the sessions one daemon runs at a time; dropping a live one only costs one rebuild. */
const MAX_SESSIONS = 200;

/**
 * The memory section of each live session. The system prompt precedes the
 * history, so changing it makes the provider bill the whole conversation again.
 * A new entry therefore waits for the next session or compaction: the session
 * that saved it has it in its history, and memory_search always reads the
 * store. Anything removed or changed takes effect on the next request.
 */
export class SessionSections {
  private readonly shown = new Map<string, Shown>();

  async build(deps: SectionDeps, { cwd, session }: PromptSectionInput): Promise<string | null> {
    try {
      const input = await readSectionInput(deps, cwd);
      if (input === null) return null;
      if (session?.id === undefined) return renderMemorySection(input);
      const last = this.shown.get(session.id);
      if (last !== undefined && last.epoch === session.historyEpoch && onlyAdded(last.input, input)) return last.text;
      const text = renderMemorySection(input);
      this.shown.delete(session.id);
      this.shown.set(session.id, { epoch: session.historyEpoch, input, text });
      const oldest = this.shown.keys().next().value;
      if (this.shown.size > MAX_SESSIONS && oldest !== undefined) this.shown.delete(oldest);
      return text;
    } catch {
      return null;
    }
  }

  /** Renews one session's section on its next request, new entries included. */
  renew(sessionId: string): void {
    this.shown.delete(sessionId);
  }
}
